import "server-only";
import { realUserId, type SessionUser } from "../auth";
import { captionSources } from "../agent/captions";
import { needsCaption } from "../calendar/where";
import { recordEdit } from "../collab";
import { db } from "../db";
import { isPlatform, type Platform } from "../domain";
import { HttpError } from "../http";
import { ACTIVE_WHERE } from "../posts/library";
import { quickFields } from "../posts/quick-edit";
import { emptyMulti, splitStory, VERSION_MAX } from "./multilingual-core";
import { langKey } from "./languages";
import { rewriteCaptions } from "./rewrite";
import { alreadyIn, type RewritePlace } from "./rewrite-core";
import { parseMeta, serializeMeta } from "../../components/create/story-meta";

/**
 * R1628: a post's captions in one other language. `rewritePost` only reads and writes words (a preview); `applyRewrite`
 * saves the ones the creator said yes to, each only where the place still holds what was shown. Dates, media, accounts
 * and titles are never touched, and a place that has already gone out is left alone.
 */

export interface RewriteRow {
  targetId: string;
  platform: Platform;
  field: "caption" | "description";
  before: string;
  after: string;
  hashtagsBefore: string;
  hashtags?: string;
  /** write = a new caption is ready; same = already in that language; out = already sent or sending; empty = no words
   *  there to rewrite; failed = the writer did not get this one right. */
  status: "write" | "same" | "out" | "empty" | "failed";
}
export type RewriteAnswer = { status: "no_words" } | { status: "ok"; language: string; rows: RewriteRow[]; charged: boolean };

const OPEN = new Set(["draft", "scheduled", "failed", "partial"]);
const EDITABLE = ["pending", "failed"];

export async function rewritePost(
  user: SessionUser,
  ownerId: string,
  input: { postId: string; language: string; /** Words typed but not saved yet, by platform. */ places?: { platform: Platform; text: string }[]; tags?: boolean },
  opts: { now?: Date; signal?: AbortSignal } = {},
): Promise<RewriteAnswer> {
  const post = await db.post.findFirst({
    where: { id: input.postId, userId: ownerId, ...ACTIVE_WHERE },
    select: { id: true, status: true, title: true, hook: true, media: { select: { originalFilename: true } }, targets: { select: { id: true, platform: true, platformStatus: true, title: true, caption: true, description: true, hashtags: true } } },
  });
  if (!post) throw new HttpError(404, "That post isn't here any more.", "NOT_FOUND");
  if (!OPEN.has(post.status)) throw new HttpError(409, "This post has already gone out, so its captions can't change here.", "POST_OUT");
  const rows: RewriteRow[] = [];
  const ask: RewritePlace[] = [];
  for (const t of post.targets) {
    if (!isPlatform(t.platform)) continue;
    const p: Platform = t.platform;
    const field = quickFields(p).body;
    const typed = input.places?.find((x) => x.platform === p)?.text;
    if (input.places && typed === undefined) continue;
    const before = typed ?? t[field] ?? "";
    const row: RewriteRow = { targetId: t.id, platform: p, field, before, after: before, hashtagsBefore: t.hashtags ?? "", status: "write" };
    // The creator is looking at these words and asked for them in another language, so they count even when they are
    // the same as the post's title or hook (a one-line caption usually is). Only a file name or a bare series tag is not words.
    const real = !!before.trim() && !needsCaption({ ...t, [field]: before }, { filename: post.media?.originalFilename ?? null, userEdited: true });
    if (!EDITABLE.includes(t.platformStatus)) row.status = "out";
    else if (!real) row.status = "empty";
    else if (alreadyIn(input.language, before)) row.status = "same";
    else ask.push({ id: t.id, platform: p, text: before, hashtags: t.hashtags ?? "" });
    rows.push(row);
  }
  if (!ask.length) return rows.some((r) => r.status === "same") ? { status: "ok", language: langKey(input.language), rows, charged: false } : { status: "no_words" };
  const src = (await captionSources(ownerId, [post.id]).catch(() => null))?.get(post.id);
  const w = await rewriteCaptions(ownerId, { language: input.language, places: ask, heard: src?.said, seen: src?.seen, tags: input.tags }, { chargeAs: "captions", payer: realUserId(user), now: opts.now, signal: opts.signal });
  if (!w.ok) {
    if (w.blocked) throw w.blocked;
    throw new HttpError(503, "The caption didn't come out right. Try again in a moment.", "AI_BUSY");
  }
  for (const r of rows) {
    if (r.status !== "write") continue;
    const got = w.items.find((i) => i.id === r.targetId);
    if (!got) r.status = "failed";
    else {
      r.after = got.text;
      if (got.hashtags && quickFields(r.platform).hashtags) r.hashtags = got.hashtags;
    }
  }
  return { status: "ok", language: langKey(input.language), rows, charged: true };
}

export interface RewriteSave {
  targetId: string;
  before: string;
  after: string;
  hashtagsBefore?: string;
  hashtags?: string;
}

/** Saves approved words. `conflict` = the place changed (or went out) since the preview, and was left as it is. */
export async function applyRewrite(user: SessionUser, ownerId: string, postId: string, language: string, items: readonly RewriteSave[]): Promise<{ applied: string[]; conflict: string[] }> {
  const post = await db.post.findFirst({ where: { id: postId, userId: ownerId, ...ACTIVE_WHERE }, select: { id: true, story: true, storyMeta: true, targets: { select: { id: true, platform: true, platformStatus: true } } } });
  if (!post) throw new HttpError(404, "That post isn't here any more.", "NOT_FOUND");
  const applied: string[] = [];
  const conflict: string[] = [];
  for (const i of items) {
    const t = post.targets.find((x) => x.id === i.targetId);
    if (!t || !isPlatform(t.platform)) continue;
    const field = quickFields(t.platform).body;
    const tags = i.hashtags !== undefined && quickFields(t.platform).hashtags;
    const was = (k: string, v: string) => (v ? { [k]: v } : { OR: [{ [k]: null }, { [k]: "" }] });
    const n = await db.postTarget.updateMany({
      where: { id: t.id, postId: post.id, platformStatus: { in: EDITABLE }, post: { userId: ownerId, status: { in: [...OPEN] } }, AND: [was(field, i.before), ...(tags ? [was("hashtags", i.hashtagsBefore ?? "")] : [])] },
      data: { [field]: i.after, ...(tags ? { hashtags: i.hashtags } : {}) },
    });
    (n.count ? applied : conflict).push(t.id);
  }
  if (applied.length) {
    await followStory(ownerId, post, language, items.filter((i) => applied.includes(i.targetId))).catch((e) => console.error("[rewrite] story", e));
    await recordEdit(user, { id: post.id }).catch((e) => console.error("[rewrite] recordEdit", e));
  }
  return { applied, conflict };
}

/**
 * The post's main caption (what the full editor opens on) follows when it was the same words as a place that changed,
 * so the editor does not show the old language over the new captions. Any other main caption is left alone.
 */
async function followStory(ownerId: string, post: { id: string; story: string | null; storyMeta: string | null }, language: string, done: readonly RewriteSave[]) {
  const flat = (s: string | null | undefined) => splitStory(s).text.replace(/\s+/g, " ").trim();
  const story = flat(post.story);
  const twin = story ? done.find((i) => flat(i.before) === story) : undefined;
  if (!twin) return;
  const lang = langKey(language);
  const next = twin.after.trim();
  const meta = parseMeta(post.storyMeta);
  const ml = meta?.ml ?? emptyMulti();
  const kept = meta ? serializeMeta({ ...meta, ml: { ...ml, mode: "only", custom: lang, versions: { ...ml.versions, [lang]: { text: next.slice(0, VERSION_MAX), tags: twin.hashtags ?? "", edited: false } }, publish: {} } }, next) : null;
  await db.post.updateMany({ where: { id: post.id, userId: ownerId, story: post.story, storyMeta: post.storyMeta }, data: { story: next, ...(kept ? { storyMeta: kept } : {}) } });
}
