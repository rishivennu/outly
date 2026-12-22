import "server-only";
import { chargeAi, refundAi } from "../ai-quota";
import { adaptCaptions } from "../ai/adapt";
import { ADAPT_MAX, isLongForm } from "../ai/adapt-core";
import type { PlatformCopy } from "../ai/creative";
import { db } from "../db";
import type { Platform } from "../domain";
import { HttpError } from "../http";
import { bannedHits, writerContext } from "./tools/content";

/**
 * R1568 Outlly Agent 2.0: captions for posts that have none. The words come from the same writer the composer and
 * the agent's content tools use (lib/ai/adapt.ts adaptCaptions: the creator's voice, their brand rules, each
 * platform's limits), written from what the creator already said about the post. Nothing here saves to a post: the
 * bulk service (lib/agent/bulk.ts) stores what was written as a preview and the creator approves it.
 *
 * Each post is one AI request on the owner's allowance, counted under "agent" exactly like the agent's other
 * writing (lib/agent/tools/common.ts chargedAi): charged first, given back when the writer had nothing usable.
 * A caption from Outlly's offline fitter is never used here: with no model there is nothing new to write.
 */

/** What a post's caption can be written from. */
export type CaptionSource = { text: string; duration: number | null; longForm: boolean; seen: string | null };

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** A file name that reads as words ("spring-sale-teaser.mp4"), never a camera's counter ("IMG_4032.MOV"). */
export function wordsOfFilename(name: string | null | undefined): string {
  const s = (name ?? "").replace(/\.[A-Za-z0-9]{2,5}$/, "").replace(/[_\-.+]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^(?:img|vid|dsc|pxl|mov|mvi|gopr|video|image|photo|clip|untitled|screen ?shot|screen ?recording|whatsapp|snapchat|signal)\b/i.test(s)) return "";
  const words = s.split(" ").filter((w) => /^\p{L}{3,}$/u.test(w));
  return words.length >= 2 ? s : "";
}

/**
 * What each post says about itself, best first: the creator's own description, what the agent's analysis found,
 * the hook and working title, and last a file name that reads as words. A post with none of these is absent.
 */
export async function captionSources(ownerId: string, postIds: string[]): Promise<Map<string, CaptionSource>> {
  const out = new Map<string, CaptionSource>();
  for (let i = 0; i < postIds.length; i += 200) {
    const rows = await db.post.findMany({
      where: { userId: ownerId, id: { in: postIds.slice(i, i + 200) } },
      select: { id: true, story: true, hook: true, title: true, media: { select: { originalFilename: true, duration: true, width: true, height: true, analysis: true } } },
    });
    for (const p of rows) {
      const analysis = parse<{ story?: unknown; seen?: unknown }>(p.media?.analysis, {});
      const told = typeof analysis.story === "string" ? analysis.story : "";
      const short = [p.hook, p.title].map((s) => (s ?? "").trim()).filter(Boolean);
      const text = ((p.story ?? "").trim() || told.trim() || [...new Set(short)].join("\n") || wordsOfFilename(p.media?.originalFilename)).slice(0, ADAPT_MAX);
      if (!text) continue;
      out.set(p.id, { text, duration: p.media?.duration ?? null, longForm: isLongForm(p.media), seen: typeof analysis.seen === "string" && analysis.seen.trim() ? analysis.seen.trim() : null });
    }
  }
  return out;
}

export type Written =
  | { ok: true; items: PlatformCopy[]; /** Words the creator asked never to use that the writer still used. */ banned: { platform: Platform; word: string }[] }
  /** blocked: the plan's AI switch is off or the allowance is used up (said as it is). Null = the writer gave nothing usable. */
  | { ok: false; blocked: HttpError | null };

/** One post's captions for its platforms. One AI request, refunded when nothing usable came back. Never throws for a model failure. */
export async function writeCaptions(who: { ownerId: string; now: Date }, src: CaptionSource, platforms: Platform[]): Promise<Written> {
  let charged: { used: number };
  try {
    charged = await chargeAi(who.ownerId, "ai", who.now, undefined, "agent");
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, blocked: e };
    throw e;
  }
  const r = await (async () => {
    const w = await writerContext(who.ownerId, src.text, platforms);
    const out = await adaptCaptions(
      { text: src.text, platforms, duration: src.duration, longForm: src.longForm, seen: src.seen ?? undefined },
      { voice: w.voice, meter: { feature: "agent", userId: who.ownerId }, timeoutMs: 20_000 },
    );
    return { out, banned: w.banned };
  })().catch((e) => {
    console.error("[agent captions]", e instanceof Error ? e.message : e);
    return null;
  });
  if (!r || r.out.source !== "ai" || !r.out.items.length) {
    await refundAi(who.ownerId, charged, "ai", who.now);
    return { ok: false, blocked: null };
  }
  return { ok: true, items: r.out.items, banned: bannedHits(r.out.items, r.banned) };
}
