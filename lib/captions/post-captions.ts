import "server-only";
import { chargeAi, refundAi } from "../ai-quota";
import type { PlatformCopy } from "../ai/creative";
import { voiceFor } from "../ai/voice";
import { realUserId, type SessionUser } from "../auth";
import { needsCaption } from "../calendar/where";
import { recordEdit } from "../collab";
import { db } from "../db";
import { isPlatform, PLATFORMS, type Platform } from "../domain";
import { HttpError } from "../http";
import { ACTIVE_WHERE } from "../posts/library";
import { quickFields } from "../posts/quick-edit";
import { captionSources, type CaptionSource } from "../agent/captions";
import { bannedHits, writerContext } from "../agent/tools/content";
import { editedHere } from "../agent/captions/caption-state-core";
import { editedTexts } from "../agent/services/scheduled";
import { parseMeta, serializeMeta, startMeta } from "../../components/create/story-meta";
import { generateVersions, knownLanguage, mergeVersions, readPrefs, type VersionsResult } from "./multilingual";
import { detectLanguage, emptyMulti, freshMerged, mainLanguage, planMain, planNeedsPick, planVersions, takeVersion, type CaptionPlan, type Detection, type Merged, type MultiMeta, type Version } from "./multilingual-core";
import { copiesFor, creatorWords, mergeRoomFor, storedVersions, type PlaceCopy } from "./post-captions-core";
import { isLatinKey, langKey } from "./languages";

/**
 * R1602: the ONE server entry for "captions for this post (or this video) with this preference", called by the
 * scheduled-post route (app/api/captions/post), the Agent (lib/agent/bulk.ts), the planner's caption tool and the
 * batch booking. The writing itself is R1600's engine (generateVersions); this file adds what every surface needs:
 *
 *  - the language: the creator's pick, the post's saved detection, the file's cache (knownLanguage: Media.analysis,
 *    then a Clipper transcript), the post's own words; unsure = ask, nothing is written or charged;
 *  - the sources: what was said, what was seen, the creator's description (lib/agent/captions captionSources), never a
 *    title or a file name;
 *  - the charge: one AI request per post however many versions, given back when nothing usable came back; one more
 *    try when a provider throws (busy), inside the same charge;
 *  - each destination's words from its saved choice (combined, original, English), and the choice saved back.
 */

export type ChargeAs = "captions" | "agent";

/** R1607: a version's key ("te", "te-Latn" for Tenglish). */
const base = (c: string | null | undefined) => langKey(c ?? "");

export type VersionCopy =
  | { ok: true; versions: Version[]; tags: string[]; model: string | null; copies: PlaceCopy[]; merged?: Merged }
  /** blocked: the plan's AI switch or allowance (said as it is). Null = the writer had nothing usable (refunded). */
  | { ok: false; blocked: HttpError | null };

/** One try more when the provider threw (a busy model); an abort is never retried. */
async function versionsWithRetry(run: () => Promise<VersionsResult | null>, signal?: AbortSignal): Promise<VersionsResult | null> {
  try {
    return await run();
  } catch (e) {
    if (signal?.aborted) throw e;
    console.warn("[post-captions] retrying after", e instanceof Error ? e.message : e);
    return run();
  }
}

/**
 * Every version in `languages` (main first) and each platform's words from them. Charged once (as `chargeAs`), refunded
 * when the writer comes back empty or throws. Never throws for a model failure.
 */
export async function writeVersionCopy(
  ownerId: string,
  input: { languages: string[]; script?: "native" | "latin"; sources: { transcript?: string | null; seen?: string | null; story?: string | null }; platforms: readonly Platform[]; plan?: CaptionPlan | null; keep?: Version[]; publish?: MultiMeta["publish"]; /** The full writer voice (the creator's rules in it); default voiceFor. */ voice?: string; /** R1607: also the one mixed caption, in the same request. */ merge?: boolean },
  opts: { chargeAs: ChargeAs; now?: Date; signal?: AbortSignal; timeoutMs?: number; /** Who the request counts against (the person, for a teammate); default the owner. */ payer?: string },
): Promise<VersionCopy> {
  const now = opts.now ?? new Date();
  const story = input.sources.story?.trim() ?? "";
  if (!input.sources.transcript?.trim() && !story && !input.sources.seen?.trim()) return { ok: false, blocked: null };
  const payer = opts.payer ?? ownerId;
  let charged: { used: number };
  try {
    charged = await chargeAi(payer, "ai", now, undefined, opts.chargeAs);
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, blocked: e };
    throw e;
  }
  const out = await (async () => {
    const voice = input.voice ?? (await voiceFor(ownerId, { about: input.sources.transcript?.trim() || story || null }));
    const gopts = { signal: opts.signal, cacheKey: ownerId, meter: { feature: opts.chargeAs, userId: ownerId }, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) };
    const merge = input.merge && input.languages.length > 1 ? { room: mergeRoomFor(input.platforms) } : null;
    return versionsWithRetry(() => generateVersions({ languages: input.languages, script: input.script, sources: input.sources, keep: input.keep, voice, merge }, gopts), opts.signal);
  })().catch((e) => {
    console.error("[post-captions]", e instanceof Error ? e.message : e);
    return null;
  });
  if (!out || !out.versions.some((v) => v.text.trim())) {
    await refundAi(payer, charged, "ai", now);
    return { ok: false, blocked: null };
  }
  const all = input.languages.map(base).map((l) => out.versions.find((v) => v.lang === l) ?? input.keep?.find((v) => base(v.lang) === l)).filter((v): v is Version => !!v?.text.trim());
  return { ok: true, versions: all, tags: out.tags, model: out.model, copies: copiesFor(input.platforms, all, input.plan, input.publish, out.merged), ...(out.merged ? { merged: out.merged } : {}) };
}

/**
 * R1607: Combine for versions already written: ONE request for the one mixed caption, refunded when nothing usable
 * came back (the versions then stay stacked). `blocked` = the plan's AI switch or allowance.
 */
export async function mergeCopy(
  ownerId: string,
  input: { versions: Version[]; sources: { transcript?: string | null; seen?: string | null; story?: string | null }; platforms: readonly Platform[]; voice?: string },
  opts: { chargeAs: ChargeAs; now?: Date; signal?: AbortSignal; timeoutMs?: number; payer?: string },
): Promise<{ ok: true; merged: Merged } | { ok: false; blocked: HttpError | null }> {
  const now = opts.now ?? new Date();
  const payer = opts.payer ?? ownerId;
  let charged: { used: number };
  try {
    charged = await chargeAi(payer, "ai", now, undefined, opts.chargeAs);
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, blocked: e };
    throw e;
  }
  const merged = await (async () => {
    const voice = input.voice ?? (await writerContext(ownerId, input.sources.story ?? input.versions[0]?.text, [...input.platforms]).catch(() => ({ voice: "" }))).voice;
    return mergeVersions({ versions: input.versions, sources: input.sources, voice, room: mergeRoomFor(input.platforms) }, { signal: opts.signal, cacheKey: ownerId, meter: { feature: opts.chargeAs, userId: ownerId }, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) });
  })().catch((e) => {
    console.error("[post-captions] merge", e instanceof Error ? e.message : e);
    return null;
  });
  if (!merged) {
    await refundAi(payer, charged, "ai", now);
    return { ok: false, blocked: null };
  }
  return { ok: true, merged };
}

/** The Agent's writer, in the shape lib/agent/captions writeCaptions returns: same charging, same "Written" result. */
export async function writeVersionCaptions(
  who: { ownerId: string; now: Date },
  src: CaptionSource,
  platforms: Platform[],
  languages: string[],
  mediaId: string | null,
): Promise<{ ok: true; items: PlatformCopy[]; banned: { platform: Platform; word: string }[] } | { ok: false; blocked: HttpError | null }> {
  const langs = await resolveLanguages(who.ownerId, languages, mediaId, src.said ?? src.text);
  // The creator's rules and this video's words to avoid go to the writer, and any that still came back are flagged,
  // the same as the one-language writer (lib/agent/captions writeCaptions).
  const ctx = await writerContext(who.ownerId, src.text, platforms).catch(() => ({ voice: "", banned: [] as string[] }));
  const avoid = src.avoid ?? [];
  const voice = [ctx.voice, avoid.length ? `Never use these words for this video: ${avoid.join("; ")}.` : ""].filter(Boolean).join("\n\n") || undefined;
  const w = await writeVersionCopy(who.ownerId, { languages: langs.languages, script: langs.script, sources: { transcript: src.said ?? null, seen: src.seen, story: src.text }, platforms, plan: { mode: "bilingual" }, voice, merge: true }, { chargeAs: "agent", now: who.now, timeoutMs: 20_000 });
  if (!w.ok) return w;
  const items = w.copies.map((c): PlatformCopy => ({ platform: c.platform, caption: c.caption, ...(quickFields(c.platform).body === "description" ? { description: c.caption } : {}), hashtags: c.hashtags, note: c.why ?? "" }));
  return { ok: true, items, banned: bannedHits(items, [...ctx.banned, ...avoid]) };
}

/**
 * The languages asked for with the main one first: "video" stands for the file's own language (cache, else the words).
 * When the video is known to be in one of the named languages, that one leads ("English and Telugu" on a Telugu reel
 * still puts Telugu first, the way the bilingual caption reads).
 */
export async function resolveLanguages(ownerId: string, languages: string[], mediaId: string | null, words: string | null | undefined): Promise<{ languages: string[]; script?: "native" | "latin" }> {
  const det = await videoLanguage(ownerId, mediaId, words);
  // R1607: a Tenglish video's own language is "te-Latn" (mainLanguage), so "video" and "tenglish" are the same version.
  const spoken = det && det.status === "ok" ? mainLanguage(det) : "";
  let out = languages.map((l) => (l === "video" ? spoken || "" : base(l))).filter(Boolean);
  out = [...new Set(out)];
  if (spoken && out.includes(spoken)) out = [spoken, ...out.filter((l) => l !== spoken)];
  if (!out.length) out = ["en"];
  return { languages: out, ...(det && out[0] === spoken && det.script === "latin" && !isLatinKey(spoken) ? { script: "latin" as const } : {}) };
}

async function videoLanguage(ownerId: string, mediaId: string | null, words: string | null | undefined): Promise<Detection | null> {
  const hit = mediaId ? await knownLanguage(ownerId, mediaId).catch(() => null) : null;
  if (hit) return hit.det;
  const t = (words ?? "").trim();
  return t ? detectLanguage([{ text: t, origin: "text" }]) : null;
}

/* ---------------- an existing post (scheduled or draft) ---------------- */

/**
 * The versions and choices onto the post, only over the storyMeta that was read. When another edit landed in between,
 * once more on the fresh one with this run's versions merged in (a version the creator edited there stays theirs), so
 * a paid preview is never lost and never charged twice.
 */
async function keepVersions(ownerId: string, post: { id: string; story: string | null; storyMeta: string | null }, meta: ReturnType<typeof parseMeta>, next: MultiMeta) {
  const save = (from: ReturnType<typeof parseMeta>, ml: MultiMeta, story: string | null, was: string | null) =>
    db.post.updateMany({ where: { id: post.id, userId: ownerId, storyMeta: was }, data: { storyMeta: serializeMeta({ ...(from ?? startMeta(null, story)), ml }, story ?? "") } });
  if ((await save(meta, next, post.story, post.storyMeta)).count) return;
  const fresh = await db.post.findFirst({ where: { id: post.id, userId: ownerId }, select: { story: true, storyMeta: true } });
  if (!fresh) return;
  const now = parseMeta(fresh.storyMeta);
  const theirs = now?.ml ?? emptyMulti();
  const edited = Object.fromEntries(Object.entries(theirs.versions).filter(([, v]) => v.edited && v.text.trim()));
  const merged: MultiMeta = { ...theirs, ...next, versions: { ...theirs.versions, ...next.versions, ...edited }, publish: { ...theirs.publish, ...next.publish } };
  const n = await save(now, merged, fresh.story, fresh.storyMeta);
  if (!n.count) console.warn("[post-captions] versions not kept: the post kept changing", post.id);
}

/** Destinations whose words may still change: not sent yet, or failed. */
const EDITABLE = ["pending", "failed"] as const;
const OPEN_STATUS = new Set(["draft", "scheduled"]);

export interface PostCaptionsInput {
  postId: string;
  /** The preference for this post; absent = the one saved on the post, else the creator's default (bilingual). */
  plan?: CaptionPlan;
  /** The creator's own language pick, when the detection was unsure. */
  pick?: string;
  /** Write the words onto the destinations. False = a preview (the versions are written and kept on the post). */
  apply?: boolean;
  /** Replace the creator's own words too (explicitly asked). */
  replace?: boolean;
  /** Write the versions again even when the post already holds them (charged). */
  regenerate?: boolean;
  /** R1607: Combine with AI: the one mixed caption from the versions (in the same request when versions are written;
   *  one request of its own when they are already on the post and it has none for them yet). */
  merge?: boolean;
}

export interface PlaceRow {
  targetId: string;
  platform: Platform;
  field: "caption" | "description";
  before: string;
  after: string;
  hashtags: string;
  /** write = will change (or changed), kept = the creator's own words, left as they are; out = already sent or sending. */
  status: "write" | "kept" | "out" | "applied" | "conflict";
  choice: string;
  why?: string;
  /** R1607: the hashtags there now, and whether apply writes `hashtags` (a tags-only change is written too). */
  hashtagsBefore?: string;
  tagsChange?: boolean;
  /** R1607: the words are the AI's one mixed caption. */
  merged?: boolean;
}

export type PostCaptionsResult =
  | { status: "needs_language"; det: Detection | null }
  | { status: "no_source" }
  | { status: "ok"; main: string; languages: string[]; versions: Version[]; rows: PlaceRow[]; charged: boolean; applied: number; merged?: Merged | null; mergeFailed?: boolean };

/**
 * Captions in the post's languages for a post already made (a scheduled one included). Its time, media and
 * destinations are never touched: only each destination's words, and only where it still holds what was read.
 * Words the creator wrote are kept unless `replace`. The versions go on the post (storyMeta "ml"), so applying
 * after a preview is not charged again.
 */
export async function postCaptions(user: SessionUser, ownerId: string, input: PostCaptionsInput, opts: { now?: Date; signal?: AbortSignal } = {}): Promise<PostCaptionsResult> {
  const read = () =>
    db.post.findFirst({
      where: { id: input.postId, userId: ownerId, ...ACTIVE_WHERE },
      select: { id: true, status: true, mediaId: true, title: true, hook: true, story: true, storyMeta: true, media: { select: { originalFilename: true } }, targets: { select: { id: true, platform: true, platformStatus: true, title: true, caption: true, description: true, hashtags: true } } },
    });
  const post = await read();
  if (!post) throw new HttpError(404, "That post isn't here any more.", "NOT_FOUND");
  if (!OPEN_STATUS.has(post.status)) throw new HttpError(409, "This post has already gone out, so its captions can't change here.", "POST_OUT");
  const meta = parseMeta(post.storyMeta);
  const ml: MultiMeta = meta?.ml ?? emptyMulti();
  const src = (await captionSources(ownerId, [post.id])).get(post.id);
  if (!src) return { status: "no_source" };
  const pick = input.pick ?? ml.pick;
  const det = ml.det ?? (await videoLanguage(ownerId, post.mediaId, src.said ?? post.story));
  const plan: CaptionPlan = input.plan ?? (ml.mode ? { mode: ml.mode, ...(ml.custom ? { custom: ml.custom } : {}) } : (await readPrefs(ownerId)).plan);
  if (planNeedsPick(plan, det, pick)) return { status: "needs_language", det };
  const main = planMain(plan, det, pick);
  const languages = planVersions(plan, main);
  const platforms = PLATFORMS.filter((p) => post.targets.some((t) => t.platform === p));

  let versions = input.regenerate ? null : storedVersions(ml, languages);
  let charged = false;
  let mergeFailed = false;
  let next: MultiMeta = { ...ml, det, pick: pick ?? "", ...(input.plan ? { mode: input.plan.mode, custom: input.plan.custom ?? "" } : {}) };
  const sources = { transcript: src.said ?? null, seen: src.seen, story: src.text };
  if (!versions) {
    // The creator's own edits of a version are context, never rewritten (unless they asked to replace).
    const keep = input.replace ? [] : Object.entries(ml.versions).filter(([l, v]) => v.edited && v.text.trim() && languages.includes(l)).map(([lang, v]) => ({ lang, text: v.text, tags: v.tags }));
    // R1607: a pair is written with its mixed caption in the same request, so "Both" places get a real merge for free.
    const w = await writeVersionCopy(ownerId, { languages, script: det?.script === "latin" && main === base(det.language) ? "latin" : undefined, sources, platforms, plan, keep, merge: languages.length > 1 }, { chargeAs: "captions", now: opts.now, signal: opts.signal, payer: realUserId(user) });
    if (!w.ok) {
      if (w.blocked) throw w.blocked;
      throw new HttpError(503, "The captions didn't come out right. Try again in a moment.", "AI_BUSY");
    }
    charged = true;
    versions = w.versions;
    for (const v of w.versions) next = takeVersion(next, v.lang, v.text, v.tags ?? "", !!input.replace).meta;
    if (w.merged) next = { ...next, merged: w.merged };
    else if (input.merge && languages.length > 1) mergeFailed = true;
  } else if (input.merge && versions.length > 1 && !freshMerged(ml.merged, versions)) {
    // R1607: Combine asked for versions already on the post: one request, then kept (opening again is free).
    const m = await mergeCopy(ownerId, { versions, sources, platforms }, { chargeAs: "captions", now: opts.now, signal: opts.signal, payer: realUserId(user) });
    if (m.ok) {
      charged = true;
      next = { ...next, merged: m.merged };
    } else if (m.blocked) throw m.blocked;
    else mergeFailed = true;
  }
  const merged = freshMerged(next.merged, versions);
  const copies = copiesFor(platforms, versions, plan, next.publish, merged);
  for (const c of copies) next = { ...next, publish: { ...next.publish, [c.platform]: c.choice } };

  const edited = await editedTexts(ownerId, [post.id]);
  const rows: PlaceRow[] = [];
  for (const t of post.targets) {
    if (!isPlatform(t.platform)) continue;
    const c = copies.find((x) => x.platform === t.platform);
    if (!c) continue;
    const field = quickFields(t.platform).body;
    const before = t[field] ?? "";
    const realWords = !needsCaption(t, { filename: post.media?.originalFilename ?? null, postTitle: post.title, hook: post.hook });
    const own = creatorWords({ realWords, editedHere: editedHere(edited.get(post.id), t), hasMeta: !!meta, ownMode: meta?.mode === "own" });
    const status: PlaceRow["status"] = !(EDITABLE as readonly string[]).includes(t.platformStatus) ? "out" : own && !input.replace ? "kept" : "write";
    const tagsNow = t.hashtags ?? "";
    // Tags: filled when empty; replaced only when asked, or when the post's words are Outlly's (not "Write my own").
    const tagsChange = status === "write" && !!quickFields(t.platform).hashtags && !!c.hashtags && c.hashtags.trim() !== tagsNow.trim() && (!!input.replace || !tagsNow.trim() || (!!meta && meta.mode !== "own"));
    rows.push({ targetId: t.id, platform: t.platform, field, before, after: status === "write" ? c.caption : before, hashtags: c.hashtags, status, choice: c.choice, hashtagsBefore: tagsNow, tagsChange, ...(c.why ? { why: c.why } : {}), ...(c.merged ? { merged: true } : {}) });
  }

  // The versions and choices go on the post either way: a preview that was paid for is never lost.
  await keepVersions(ownerId, post, meta, next);

  let applied = 0;
  if (input.apply) {
    for (const r of rows) {
      // R1607 (L5): words unchanged but hashtags new is still a change: the hashtags are written.
      if (r.status !== "write" || (r.after === r.before && !r.tagsChange)) continue;
      const t = post.targets.find((x) => x.id === r.targetId)!;
      const data: Record<string, string> = {};
      if (r.after !== r.before) data[r.field] = r.after;
      if (r.tagsChange) data.hashtags = r.hashtags;
      // Only where the destination still holds the words (and tags) that were read: an edit made a moment ago wins.
      const n = await db.postTarget.updateMany({ where: { id: t.id, postId: post.id, platformStatus: { in: [...EDITABLE] }, [r.field]: t[r.field], ...(r.tagsChange ? { hashtags: t.hashtags } : {}) }, data });
      if (n.count) {
        r.status = "applied";
        applied++;
      } else r.status = "conflict";
    }
    if (applied) await recordEdit(user, { id: post.id }).catch((e) => console.error("[post-captions] recordEdit", e));
  }
  return { status: "ok", main, languages, versions, rows, charged, applied, merged, ...(mergeFailed ? { mergeFailed: true } : {}) };
}
