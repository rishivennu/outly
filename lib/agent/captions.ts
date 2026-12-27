import "server-only";
import { chargeAi, refundAi } from "../ai-quota";
import { adaptCaptions } from "../ai/adapt";
import { ADAPT_MAX, isLongForm, type CaptionLanguage } from "../ai/adapt-core";
import type { PlatformCopy } from "../ai/creative";
import { db } from "../db";
import type { Platform } from "../domain";
import { HttpError } from "../http";
import type { CaptionSources, SourceKind } from "./contract";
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

/** What a post's caption can be written from. `kinds` (R1595) says which sources it came from. */
/** `said`: the transcript part of `text`. `avoid` (R1598): words this one request must keep out, on top of the creator's rules. */
export type CaptionSource = { text: string; duration: number | null; longForm: boolean; seen: string | null; kinds: SourceKind[]; said?: string | null; avoid?: string[] };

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

type Word = { w: string; s: number; e: number };
const TRANSCRIPT_MAX = 1500;

/** The words spoken in [start, end) of a transcript (the whole of it with no range), capped. */
export function spokenText(wordsJson: string | null | undefined, range: { start: number; end: number } | null): string {
  const words = parse<Word[]>(wordsJson, []);
  if (!Array.isArray(words)) return "";
  const said = words.filter((w) => w && typeof w.w === "string" && (!range || (w.s >= range.start - 0.05 && w.s < range.end))).map((w) => w.w.trim()).filter(Boolean).join(" ");
  return said.length > TRANSCRIPT_MAX ? `${said.slice(0, TRANSCRIPT_MAX).replace(/\s+\S*$/, "")}…` : said;
}

/** Transcripts by post: a Clipper clip's own part of its job's transcript, else the transcript of the post's whole video. */
async function transcriptsOf(ownerId: string, posts: { id: string; mediaId: string | null }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!posts.length) return out;
  const clips = await db.generatedClip.findMany({ where: { ownerId, postId: { in: posts.map((p) => p.id) } }, select: { postId: true, jobId: true, start: true, end: true } });
  const mediaIds = [...new Set(posts.flatMap((p) => (p.mediaId ? [p.mediaId] : [])))];
  const jobs = mediaIds.length ? await db.clipJob.findMany({ where: { mediaId: { in: mediaIds }, transcript: { isNot: null } }, select: { id: true, mediaId: true }, orderBy: { createdAt: "desc" } }) : [];
  const jobIds = [...new Set([...clips.map((c) => c.jobId), ...jobs.map((j) => j.id)])];
  const tx = jobIds.length ? await db.clipTranscript.findMany({ where: { ownerId, jobId: { in: jobIds } }, select: { jobId: true, words: true } }) : [];
  const words = new Map(tx.map((t) => [t.jobId, t.words]));
  for (const c of clips) {
    const said = c.postId ? spokenText(words.get(c.jobId), { start: c.start, end: c.end }) : "";
    if (c.postId && said) out.set(c.postId, said);
  }
  for (const p of posts) {
    if (out.has(p.id) || !p.mediaId) continue;
    const job = jobs.find((j) => j.mediaId === p.mediaId && words.has(j.id));
    const said = job ? spokenText(words.get(job.id), null) : "";
    if (said) out.set(p.id, said);
  }
  return out;
}

/**
 * R1595 (spec 6): what each post's caption can be written from, best first: what was said in it (a transcript), what
 * the analysis of its frames found, then the creator's own description and chosen hook. A working title and a file
 * name are never sources: a post with none of the four is absent from the map and is reported as cannot_analyze,
 * never given a guessed caption.
 */
export async function captionSources(ownerId: string, postIds: string[]): Promise<Map<string, CaptionSource>> {
  const out = new Map<string, CaptionSource>();
  for (let i = 0; i < postIds.length; i += 200) {
    const rows = await db.post.findMany({
      where: { userId: ownerId, id: { in: postIds.slice(i, i + 200) } },
      select: { id: true, mediaId: true, story: true, hook: true, media: { select: { duration: true, width: true, height: true, analysis: true } } },
    });
    const said = await transcriptsOf(ownerId, rows);
    for (const p of rows) {
      const analysis = parse<{ story?: unknown; seen?: unknown }>(p.media?.analysis, {});
      const told = typeof analysis.story === "string" ? analysis.story.trim() : "";
      const seen = typeof analysis.seen === "string" && analysis.seen.trim() ? analysis.seen.trim() : null;
      const kinds: SourceKind[] = [];
      const parts: string[] = [];
      const add = (kind: SourceKind, text: string | null | undefined) => {
        const t = (text ?? "").trim();
        if (!t || parts.includes(t)) return;
        parts.push(t);
        if (!kinds.includes(kind)) kinds.push(kind);
      };
      const story = (p.story ?? "").trim();
      add("transcript", said.get(p.id) ? `Said in the video: ${said.get(p.id)}` : "");
      add("analysis", told);
      add("metadata", story);
      if (!parts.length) add("metadata", p.hook);
      if (seen && !kinds.includes("analysis")) kinds.push("analysis");
      const text = parts.join("\n\n").slice(0, ADAPT_MAX);
      if (!text && !seen) continue;
      out.set(p.id, { text: text || seen!, duration: p.media?.duration ?? null, longForm: isLongForm(p.media), seen, kinds, said: said.get(p.id) ? `Said in the video: ${said.get(p.id)}` : null });
    }
  }
  return out;
}

/** The contract view of captionSources: one entry per post, `analyzable: false` = cannot_analyze. */
export async function sourcesOf(ownerId: string, postIds: string[]): Promise<CaptionSources[]> {
  const found = await captionSources(ownerId, postIds);
  return postIds.map((postId) => {
    const s = found.get(postId);
    return { postId, kinds: s?.kinds ?? [], analyzable: !!s };
  });
}

export type Written =
  | { ok: true; items: PlatformCopy[]; /** Words the creator asked never to use that the writer still used. */ banned: { platform: Platform; word: string }[] }
  /** blocked: the plan's AI switch is off or the allowance is used up (said as it is). Null = the writer gave nothing usable. */
  | { ok: false; blocked: HttpError | null };

/** One post's captions for its platforms. One AI request, refunded when nothing usable came back. Never throws for a model failure. */
/** `language` (R1598): the language to write in; null = the creator's own, as before. */
export async function writeCaptions(who: { ownerId: string; now: Date }, src: CaptionSource, platforms: Platform[], language: CaptionLanguage | null = null): Promise<Written> {
  let charged: { used: number };
  try {
    charged = await chargeAi(who.ownerId, "ai", who.now, undefined, "agent");
  } catch (e) {
    if (e instanceof HttpError) return { ok: false, blocked: e };
    throw e;
  }
  const r = await (async () => {
    const w = await writerContext(who.ownerId, src.text, platforms);
    const avoid = src.avoid ?? [];
    const voice = avoid.length ? `${w.voice}\n\nNever use these words for this video: ${avoid.join("; ")}.` : w.voice;
    const out = await adaptCaptions(
      { text: src.text, platforms, duration: src.duration, longForm: src.longForm, seen: src.seen ?? undefined, ...(language ? { language } : {}) },
      { voice, meter: { feature: "agent", userId: who.ownerId }, timeoutMs: 20_000 },
    );
    return { out, banned: [...w.banned, ...avoid] };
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
