import { ApiError } from "./api";
import { PLATFORM_META, platformLength, type Platform } from "../domain";
import type { BulkPlatformCopy } from "../posts/bulk";
import { creatorDetection, detectLanguage, emptyMulti, mainLanguage, mainMismatch, planMain, planNeedsPick, planVersions, speechOf, splitStory, VERSION_MAX, wrongLanguage, type CaptionPlan, type Detection, type Merged, type MultiMeta, type Version } from "../captions/multilingual-core";
import { copyFor, mergeRoomFor } from "../captions/post-captions-core";
import { langKey } from "../captions/languages";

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
  /** R1602: the caption preference for this post (Original / English / Bilingual / Custom); absent = English only, as before. */
  plan?: CaptionPlan | null;
  /** R1607: the row's language, picked by the creator ("te", "te-Latn"); the watch writes in it. */
  pick?: string | null;
}
/** R1602: what is known of one video's spoken language (/api/ai/language: the file's cache, else a short probe). */
export interface HeardLanguage {
  det: Detection | null;
  heard: string;
}
export interface GenDeps {
  /** Frames of the video, read in this browser. */
  frames: (signal: AbortSignal) => Promise<{ frames: string[]; duration: number }>;
  /** A POST to an Outlly route; rejects with ApiError like api(). */
  post: <T>(url: string, body: unknown, signal: AbortSignal) => Promise<T>;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  callMs?: number;
  /** R1602: this video's language, found on its own (never blocks the upload; null = not known, the words decide). */
  language?: (signal: AbortSignal) => Promise<HeardLanguage | null>;
}
export interface GenResult {
  story: string;
  seen?: string;
  /** Where the story came from: the video, or the creator's own words. */
  from: "video" | "words";
  copy: CopyMap;
  core?: string;
  /** R1602: the caption in more than one language, as Create keeps it (storyMeta "ml"): versions, detection, each place's choice. */
  ml?: MultiMeta;
}

/** R1602: how long a row's caption waits for its language; past it, the plan's language from the words is used (the lookup is never charged). */
export const HEARD_WAIT_MS = 20_000;
/** R1607: how long the watch waits for the words the probe heard (it writes from them, in their language). */
export const WATCH_HEARD_WAIT_MS = 8_000;
export function withinTime<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<null>((r) => (timer = setTimeout(() => r(null), ms)))]).finally(() => clearTimeout(timer));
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
  let ticket: string | undefined;
  // R1607 (L2): words typed by the creator have no watch, so the writer's own paid answer hands the ticket on.
  const pair = !!input.plan;
  // R1602: the language is found beside the watch, never in its way; a failed lookup is only "not known".
  const heardP = deps.language ? deps.language(signal).catch(() => null) : Promise.resolve(null);
  if (!story && words) {
    story = words;
    from = "words";
  }
  if (!story) {
    const read = await deps.frames(signal);
    if (!read.frames.length) throw new NoFramesError();
    if (read.duration > 0) duration = read.duration;
    const redo = input.ask === "redo" && input.story?.trim() ? { previous: input.story.trim().slice(0, 2000) } : undefined;
    // R1607: the watch writes from what was said, in the row's language (a pick, else a sure detection).
    const h = await withinTime(heardP, WATCH_HEARD_WAIT_MS);
    const spoken = speechOf(input.pick ? { pick: input.pick, det: h?.det ?? null } : null, h?.det ?? null, h?.heard ?? "");
    const said = { ...(spoken.heard ? { transcript: spoken.heard.slice(0, 6000) } : {}), ...(spoken.language ? { language: spoken.language } : {}) };
    const r = await withRetries(
      () =>
        timedCall(
          (s) =>
            deps.post<{ story?: string; seen?: string; skipped?: string; ticket?: string }>("/api/ai/video-caption", { frames: read.frames, ...(duration ? { duration } : {}), ...said, ...(redo ? { redo } : {}) }, s).then((x) => {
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
    ticket = r.ticket || undefined;
  }
  const places = input.platforms;
  const fresh = input.ask !== "all";
  const a = await withRetries(
    () =>
      timedCall(
        (s) =>
          deps
            .post<{ core?: string; items?: AdaptItem[]; source?: string; clarify?: string; ticket?: string }>(
              "/api/ai/adapt",
              { text: story!.slice(0, 4000), platforms: places, ...(input.longForm ? { longForm: true } : {}), ...(duration ? { duration } : {}), ...(seen ? { seen: seen.slice(0, 1500) } : {}), noClarify: true, ...(fresh ? { fresh: true } : {}), ...(pair && !ticket ? { pair: true } : {}) },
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
  const copy = editCopyOf(a.items!, places);
  if (!ticket && a.ticket) ticket = a.ticket;
  const ml = input.plan ? await versionsFor({ plan: input.plan, story: story!, seen, ticket, heard: await withinTime(heardP, HEARD_WAIT_MS), places, copy, ...(input.pick ? { pick: input.pick } : {}) }, deps, signal, retry) : undefined;
  return { story: story!, ...(seen ? { seen } : {}), from, copy, ...(a.core?.trim() ? { core: a.core.trim() } : {}), ...(ml ? { ml } : {}) };
}

/**
 * R1602: the other version(s) of one video's caption, the way Create writes them (R1600): the watch's caption is the
 * main language's version, the rest follow in one call on the watch's ticket (free; without one it is one AI request).
 * Each place whose choice is not the original (combined, English) takes its words from the versions; its title stays.
 * Unsure of the language, or English only: nothing more is written. A failed call leaves the copy as it was.
 */
async function versionsFor(
  o: { plan: CaptionPlan; story: string; seen?: string; ticket?: string; heard: HeardLanguage | null; places: readonly Platform[]; copy: CopyMap; pick?: string },
  deps: GenDeps,
  signal: AbortSignal,
  retry: { signal: AbortSignal; wait?: (ms: number, signal?: AbortSignal) => Promise<void> },
): Promise<MultiMeta> {
  const main = splitStory(o.story);
  const textDet = main.text ? detectLanguage([{ text: main.text, origin: "text" }]) : null;
  const heardDet = o.heard?.det ?? textDet;
  const det = o.pick ? creatorDetection(o.pick, heardDet) : heardDet;
  const ml: MultiMeta = { ...emptyMulti(), det, pick: o.pick ?? "", mode: o.plan.mode, custom: o.plan.custom ?? "" };
  // R1607 (L3): unsure = nothing is written in a language; the row asks, and its unused ticket waits for the pick.
  if (planNeedsPick(o.plan, det, o.pick)) return o.ticket ? { ...ml, ticket: o.ticket } : ml;
  // R1628: "Tenglish only" is written in Tenglish whatever the video speaks.
  const only = o.plan.mode === "only";
  const lang = planMain(o.plan, det, o.pick);
  const langs = planVersions(o.plan, lang);
  // The words are the main version only when they are in its language (a picked language they are not in is written too).
  const wordsLang = textDet && textDet.status !== "no_speech" ? mainLanguage(textDet) : "";
  const mainV: Version = { lang, text: main.text.slice(0, VERSION_MAX), tags: main.tags };
  // R1607 (P0-3): a sure Telugu video whose watch wrote English must not store that English as the Telugu version.
  const fits = only ? !wrongLanguage(lang, mainV.text) && (!wordsLang || wordsLang === lang) : !mainMismatch(lang, mainV.text) && (!o.pick || !wordsLang || wordsLang === lang);
  if (fits) ml.versions[lang] = { text: mainV.text, tags: mainV.tags ?? "", edited: false };
  if ((fits && langs.length < 2) || !mainV.text) return ml;
  const got = await withRetries(
    (attempt) =>
      timedCall(
        (s) =>
          deps
            .post<{ versions?: Version[]; merged?: Merged; skipped?: string }>(
              "/api/ai/captions/multilingual",
              {
                languages: langs,
                ...(det?.script === "latin" && langKey(det.language) === lang ? { script: "latin" } : {}),
                ...(o.heard?.heard ? { transcript: o.heard.heard.slice(0, 6000) } : {}),
                ...(o.seen ? { seen: o.seen.slice(0, 1200) } : {}),
                story: o.story.slice(0, 6000),
                keep: fits ? [{ lang, text: mainV.text, tags: mainV.tags ?? "" }] : [],
                // R1607: the "Both" places get one AI-mixed caption, written in this same request.
                ...(langs.length > 1 ? { merge: true, room: mergeRoomFor(o.places) } : {}),
                // The ticket is good once: a retry after it was spent is charged like any other ask.
                ...(o.ticket && attempt === 0 ? { ticket: o.ticket } : {}),
              },
              s,
            )
            .then((x) => {
              if (!x.versions?.length) throw new BusyError();
              return x;
            }),
        signal,
        deps.callMs,
      ),
    retry,
  ).catch((e) => {
    if (signal.aborted) throw e;
    return { versions: [] as Version[], merged: undefined };
  });
  const written = (l: string) => got.versions?.find((v) => langKey(v.lang) === l);
  const head = fits ? mainV : written(lang);
  const versions: Version[] = [...(head?.text.trim() ? [{ ...head, lang }] : []), ...langs.slice(1).map((l) => written(l)).filter((v): v is Version => !!v?.text.trim())];
  for (const v of versions) ml.versions[langKey(v.lang)] = { text: v.text.slice(0, VERSION_MAX), tags: v.tags ?? "", edited: false };
  if (got.merged?.text) ml.merged = got.merged;
  if (!versions.length || (fits && versions.length < 2)) return ml;
  for (const p of o.places) {
    const c = copyFor(p, versions, o.plan, undefined, ml.merged);
    if (!c) continue;
    ml.publish[p] = c.choice;
    if (c.choice === "original" && fits) continue;
    o.copy[p] = { title: o.copy[p]?.title ?? "", caption: c.caption, hashtags: c.hashtags };
  }
  return ml;
}

/**
 * R1607 (L3): a batch row's language picked (or corrected) by the creator, and its caption plan: the versions are
 * written again for it, in ONE call, on the row's unused ticket when it still has one (free), else one AI request.
 * The places' words follow the new versions; titles stay. A failed call leaves the row's words as they were.
 */
export async function rowVersions(
  o: { pick: string; plan: CaptionPlan; story: string; seen?: string; ml?: MultiMeta | null; places: readonly Platform[]; copy: CopyMap | undefined },
  deps: Pick<GenDeps, "post" | "wait" | "callMs">,
  signal: AbortSignal,
): Promise<{ ml: MultiMeta; copy: CopyMap }> {
  const copy: CopyMap = { ...(o.copy ?? {}) };
  const heard = o.ml?.det ? { det: o.ml.det, heard: "" } : null;
  const ml = await versionsFor({ plan: o.plan, story: o.story, seen: o.seen, ticket: o.ml?.ticket, heard, places: o.places, copy, pick: o.pick }, deps as GenDeps, signal, { signal, ...(deps.wait ? { wait: deps.wait } : {}) });
  // R1607 (M2): a failed versions call must not replace the row's versions with fewer; the row keeps what it had.
  const langs = planVersions(o.plan, planMain(o.plan, ml.det, o.pick));
  if (langs.some((l) => !ml.versions[l]?.text.trim())) throw new Error("The captions didn't come out right. Try again.");
  return { ml, copy };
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
