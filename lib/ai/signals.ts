import "server-only";
import { createHash } from "node:crypto";
import { db } from "../db";
import { clicheHits } from "./cliche-core";
import { editRatio, launchKind, learn, LEARN_WINDOW, type SignalKind } from "./learn-core";
import { bodyOf } from "./voice-profile-core";
import { getVoice, learnedKey } from "./voice";
import type { RedoReason } from "./redo-core";

/**
 * R1544-R1547: what creators do with Outlly's captions, written down (CaptionSignal) so Outlly learns from it per
 * creator (lib/ai/learn-core.ts, read back by voiceFor) and the admins can see caption quality (/admin/caption-quality).
 * Every function here is best effort: a signal that can't be saved never stops a caption or a launch.
 */

/** Signals older than this are deleted when the creator's next one is written. */
export const CAPTION_SIGNAL_DAYS = 120;
const TEXT_MAX = 2000;

export type Surface = "video" | "photo" | "text" | "platform";

/** A short, stable key of a caption's words (no hashtag lines, case and spacing folded). */
export const aiKeyOf = (text: string) =>
  createHash("sha256")
    .update(bodyOf(text).toLowerCase().replace(/\s+/g, " ").trim())
    .digest("base64url")
    .slice(0, 16);

const clip = (s: string | null | undefined) => (s ? s.slice(0, TEXT_MAX) : null);

/** Outlly wrote a caption (and, on a redo, the creator turned the one before it down, with their reason). */
export async function recordGenerated(userId: string, o: { surface: Surface; model?: string | null; text: string; redo?: { previous: string; reason?: RedoReason | null } | null; postId?: string | null }) {
  try {
    const rows = [];
    if (o.redo?.previous?.trim())
      rows.push({ userId, postId: o.postId ?? null, kind: "regenerated", surface: o.surface, aiKey: aiKeyOf(o.redo.previous), aiText: clip(o.redo.previous), reason: o.redo.reason ?? null, cliches: clicheHits(o.redo.previous).length });
    rows.push({ userId, postId: o.postId ?? null, kind: "generated", surface: o.surface, model: o.model ?? null, aiKey: aiKeyOf(o.text), aiText: clip(o.text), cliches: clicheHits(o.text).length });
    await db.captionSignal.createMany({ data: rows });
    if (o.redo?.reason) await relearn(userId);
  } catch (e) {
    console.error("[caption-signal]", e);
  }
}

/**
 * At launch: Outlly's caption for this post (StoryMeta.original) against the one going out (Post.story). Nothing is
 * written when Outlly never wrote one, or when the same words already went out once (a resend or a reschedule).
 */
export async function recordLaunch(userId: string, post: { id: string; story: string | null; storyMeta: string | null; format?: string | null }) {
  try {
    const meta = parseMetaLoose(post.storyMeta);
    const ai = meta.original.trim();
    const final = (post.story ?? "").trim();
    if (!ai || !final) return;
    const kind = meta.mode === "own" ? "replaced" : launchKind(ai, final);
    const key = aiKeyOf(ai);
    // Any earlier launch of this post with these words (not just one of them) makes this a resend.
    const before = await db.captionSignal.findFirst({ where: { userId, postId: post.id, kind: { in: ["published", "edited", "replaced"] }, finalText: clip(final) }, orderBy: { createdAt: "desc" }, select: { id: true } });
    if (before) return;
    const made = await db.captionSignal.findFirst({ where: { userId, aiKey: key, kind: "generated" }, orderBy: { createdAt: "desc" }, select: { model: true, surface: true } });
    await db.captionSignal.create({
      data: { userId, postId: post.id, kind, surface: made?.surface ?? (post.format === "video" || !post.format ? "video" : "photo"), model: made?.model ?? null, aiKey: key, aiText: clip(ai), finalText: clip(final), editRatio: editRatio(bodyOf(ai), bodyOf(final)), cliches: clicheHits(ai).length },
    });
    await relearn(userId);
    await db.captionSignal.deleteMany({ where: { userId, createdAt: { lt: new Date(Date.now() - CAPTION_SIGNAL_DAYS * 86_400_000) } } });
  } catch (e) {
    console.error("[caption-signal]", e);
  }
}

/** The creator's learned rules, worked out again from their latest signals and saved for voiceFor (not while voice memory is off). */
export async function relearn(userId: string) {
  if (!(await getVoice(userId)).on) return;
  const rows = await db.captionSignal.findMany({
    where: { userId, kind: { in: ["regenerated", "published", "edited", "replaced"] } },
    orderBy: { createdAt: "desc" },
    take: LEARN_WINDOW,
    select: { kind: true, aiText: true, finalText: true, reason: true, createdAt: true },
  });
  const l = learn(rows.map((r) => ({ kind: r.kind as SignalKind, aiText: r.aiText, finalText: r.finalText, reason: r.reason, at: r.createdAt })));
  const value = JSON.stringify(l);
  await db.setting.upsert({ where: { key: learnedKey(userId) }, create: { key: learnedKey(userId), value }, update: { value } });
}

/** The two StoryMeta fields read here, from the saved JSON; anything unreadable is empty. */
function parseMetaLoose(raw: string | null): { mode: string; original: string } {
  if (!raw) return { mode: "generate", original: "" };
  try {
    const o = JSON.parse(raw) as { mode?: unknown; original?: unknown };
    return { mode: o.mode === "own" ? "own" : "generate", original: typeof o.original === "string" ? o.original : "" };
  } catch {
    return { mode: "generate", original: "" };
  }
}
