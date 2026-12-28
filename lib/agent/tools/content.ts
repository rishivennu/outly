import "server-only";
import { z } from "zod";
import { db } from "../../db";
import { ownedMedia } from "../../services";
import { isImageMime } from "../../formats";
import { storage } from "../../storage";
import { PLATFORM_META, type Platform } from "../../domain";
import { generateVideoStory, TRANSCRIPT_MAX } from "../../ai/video-caption";
import { generatePhotoCopy } from "../../ai/photo-caption";
import { generateHooks, type PlatformCopy, type Tone } from "../../ai/creative";
import { adaptCaptions } from "../../ai/adapt";
import { offlineAdapt } from "../../ai/adapt-core";
import { voiceFor } from "../../ai/voice";
import { getBrandProfile } from "../../intelligence/memory";
import { createJob } from "../../clipper/jobs";
import type { AgentTool, ToolCtx, ToolResult } from "../types";
import { always, asCreator, chargedAi, depCaptions, depStory, fromError, idInput, platformsInput } from "./common";
import { LANG_RE, languageName } from "../../captions/languages";
import { knownLanguage, readPrefs } from "../../captions/multilingual";
import { mainLanguage, needsPick, planVersions, speechOf, type CaptionPlan } from "../../captions/multilingual-core";
import { resolveLanguages, writeVersionCopy } from "../../captions/post-captions";
import { quickFields } from "../../posts/quick-edit";

/** R1410: the content tools. Each one calls the writer Create already uses; nothing here invents a second one. */

const mediaInput = z.object({ mediaId: idInput });
type MediaInput = z.infer<typeof mediaInput>;

const ClientFrames = z.object({
  kind: z.literal("frames"),
  frames: z.array(z.string().min(16).max(1_200_000)).min(1).max(12),
  transcript: z.string().max(40_000).optional(),
  duration: z.number().positive().max(36_000).optional(),
});

/** The tab may send bare base64 or data URLs (components/create/frame.ts readFrames). */
export function frameImages(frames: string[]) {
  return frames.map((f) => {
    const m = /^data:(image\/(?:jpeg|png|webp));base64,(.*)$/s.exec(f);
    return m ? { mime: m[1], data: m[2] } : { mime: "image/jpeg", data: f };
  });
}

type Analysis = { story: string; seen?: string; hashtags?: string; model: string; at: string };

function parseAnalysis(raw: string | null | undefined): Analysis | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Analysis>;
    return typeof v.story === "string" && v.story.trim() ? (v as Analysis) : null;
  } catch {
    return null;
  }
}

const meter = (ctx: ToolCtx) => ({ meter: { feature: "agent", userId: ctx.ownerId }, signal: ctx.signal });

async function loadMedia(ctx: ToolCtx, mediaId: string) {
  return asCreator(ctx, (u) => ownedMedia(u.id, mediaId));
}

const framesNeeded = (mediaId: string, what: string): ToolResult => ({
  outcome: "needs_client",
  output: { mediaId, needsClient: { kind: "frames", mediaId } },
  message: `Keep the Agent tab open: it needs to look at ${what} first.`,
});

/** Same budget as app/api/ai/photo-caption: Gemini takes about 20 MB a request, and base64 adds a third. */
export const PHOTO_BUDGET = 12 * 1024 * 1024;

const tellMe = (why: string): ToolResult => ({
  outcome: "failed",
  message: `${why} Tell me what the photo shows and I will write the caption from that.`,
  question: "What does the photo show? A sentence is enough.",
});

const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** The photo's bytes from storage, or "too_big" past the budget. Photos are read here: the tab's frame reader only plays videos. */
async function photoBytes(key: string, signal?: AbortSignal): Promise<Buffer | "too_big"> {
  const { stream, size } = await storage.read(key);
  try {
    if (size > PHOTO_BUDGET) return "too_big";
    const parts: Buffer[] = [];
    let total = 0;
    for await (const c of stream) {
      signal?.throwIfAborted();
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
      total += b.length;
      if (total > PHOTO_BUDGET) return "too_big";
      parts.push(b);
    }
    return Buffer.concat(parts);
  } finally {
    stream.destroy();
  }
}

async function storeAnalysis(ctx: ToolCtx, mediaId: string, a: Analysis) {
  // R1600: merged, so what else is kept on the file (its spoken language) survives a new watch.
  const m = await db.media.findFirst({ where: { id: mediaId, userId: ctx.ownerId }, select: { analysis: true } });
  let was: Record<string, unknown> = {};
  try {
    const v = m?.analysis ? JSON.parse(m.analysis) : null;
    if (v && typeof v === "object" && !Array.isArray(v)) was = v;
  } catch {
    /* unreadable: replaced */
  }
  await db.media.updateMany({ where: { id: mediaId, userId: ctx.ownerId }, data: { analysis: JSON.stringify({ ...was, ...a }) } });
}

const analyzeVideo: AgentTool<MediaInput> = {
  name: "analyze_uploaded_video",
  category: "content",
  title: "Watch the video",
  description: "Looks at frames of an uploaded video (and its speech, when the tab has it) and writes what it is about. Reuses an earlier analysis.",
  input: mediaInput,
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 45_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, { mediaId }) {
    try {
      const media = await loadMedia(ctx, mediaId);
      if (isImageMime(media.mimeType)) return { outcome: "failed", message: "That file is a photo, not a video." };
      const before = parseAnalysis(media.analysis);
      if (before) return { outcome: "ok", output: { mediaId, story: before.story, seen: before.seen ?? null, duration: media.duration ?? null, reused: true }, message: "Used the analysis Outlly already has for this video." };
      const client = ClientFrames.safeParse(ctx.client);
      if (!client.success) return framesNeeded(mediaId, "a few frames of the video");
      const c = client.data;
      // R1607: what the file's language probe heard, and its language, when the tab sent no transcript.
      const known = await knownLanguage(ctx.ownerId, mediaId).catch(() => null);
      const spoken = speechOf(known?.corrected ? { pick: mainLanguage(known.det), det: known.det } : null, known?.det ?? null, known?.heard ?? "");
      const transcript = c.transcript?.trim().slice(0, TRANSCRIPT_MAX) || spoken.heard.slice(0, TRANSCRIPT_MAX) || null;
      const voice = await voiceFor(ctx.ownerId, { about: transcript ?? undefined });
      const duration = c.duration ?? media.duration ?? null;
      const { value, blocked } = await chargedAi(
        ctx,
        () => generateVideoStory(frameImages(c.frames), transcript, { voice, duration, language: spoken.language || null, ...meter(ctx) }),
        (v) => !!v.story.trim(),
      );
      if (blocked) return fromError(blocked, "The video could not be analysed.");
      if (!value) return { outcome: "failed", message: "No AI model could watch the video right now. Tell me what it is about and I will write from that." };
      const a: Analysis = { story: value.story, ...(value.seen ? { seen: value.seen } : {}), model: "agent", at: ctx.now.toISOString() };
      await storeAnalysis(ctx, mediaId, a);
      return { outcome: "ok", output: { mediaId, story: a.story, seen: a.seen ?? null, duration, reused: false }, message: "Watched the video and wrote down what it is about." };
    } catch (e) {
      return fromError(e, "The video could not be analysed.");
    }
  },
};

const analyzeImage: AgentTool<MediaInput> = {
  name: "analyze_uploaded_image",
  category: "content",
  title: "Look at the photo",
  description: "Looks at an uploaded photo and writes a first caption, hashtags and alt text. Reuses an earlier analysis.",
  input: mediaInput,
  risk: "none",
  sideEffect: "internal",
  approval: "never",
  timeoutMs: 45_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, { mediaId }) {
    try {
      const media = await loadMedia(ctx, mediaId);
      if (!isImageMime(media.mimeType)) return { outcome: "failed", message: "That file is a video, not a photo." };
      const before = parseAnalysis(media.analysis);
      if (before) return { outcome: "ok", output: { mediaId, story: before.story, seen: before.seen ?? null, hashtags: before.hashtags ?? null, reused: true }, message: "Used the analysis Outlly already has for this photo." };
      const client = ClientFrames.safeParse(ctx.client);
      let images: { mime: string; data: string }[];
      if (client.success) images = frameImages(client.data.frames.slice(0, 1));
      else {
        const tooBig = "This photo is too large for the assistant to look at (over 12 MB).";
        if (media.mimeType !== "image/jpeg") return tellMe("The assistant reads JPEG photos, and this file is a different kind.");
        if (media.size > PHOTO_BUDGET) return tellMe(tooBig);
        const bytes = await photoBytes(media.storageKey, ctx.signal);
        if (bytes === "too_big") return tellMe(tooBig);
        if (!isJpeg(bytes)) return tellMe("The stored file is not a JPEG the assistant can read.");
        images = [{ mime: "image/jpeg", data: bytes.toString("base64") }];
      }
      const voice = await voiceFor(ctx.ownerId);
      const { value, blocked } = await chargedAi(ctx, () => generatePhotoCopy(images, "photo", { voice, ...meter(ctx) }), (v) => !!v.caption.trim());
      if (blocked) return fromError(blocked, "The photo could not be analysed.");
      if (!value) return { outcome: "failed", message: "No AI model could look at the photo right now. Tell me what it shows and I will write from that." };
      const a: Analysis = { story: value.caption, ...(value.alts[0] ? { seen: value.alts[0] } : {}), ...(value.hashtags ? { hashtags: value.hashtags } : {}), model: "agent", at: ctx.now.toISOString() };
      await storeAnalysis(ctx, mediaId, a);
      return { outcome: "ok", output: { mediaId, story: a.story, seen: a.seen ?? null, hashtags: a.hashtags ?? null, alts: value.alts, reused: false }, message: "Looked at the photo and wrote a first caption." };
    } catch (e) {
      return fromError(e, "The photo could not be analysed.");
    }
  },
};

const TONES = ["default", "punchier", "professional", "genz"] as const;
const hookInput = z.object({ story: z.string().trim().min(1).max(2000).optional(), tone: z.enum(TONES).optional() });

const generateHook: AgentTool<z.infer<typeof hookInput>> = {
  name: "generate_hook",
  category: "content",
  title: "Write opening hooks",
  description: "Writes three opening lines for the video from what it is about (from the analysis step, or story).",
  input: hookInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 30_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const story = input.story ?? depStory(ctx)?.story ?? "";
    if (!story.trim()) return { outcome: "needs_info", message: "I need to know what the video is about to write hooks.", question: "What is the video about, in a sentence or two?" };
    const tone: Tone = input.tone ?? "default";
    const voice = await voiceFor(ctx.ownerId, { about: story });
    const { value, blocked } = await chargedAi(ctx, () => generateHooks(story, tone, [], { voice, ...meter(ctx) }), (v) => v.source === "gemini");
    if (blocked) return fromError(blocked, "The hooks could not be written.");
    const r = value;
    if (!r || !r.hooks.length) return { outcome: "failed", message: "The hooks could not be written." };
    const offline = r.source !== "gemini";
    return {
      outcome: "ok",
      output: { story, hooks: r.hooks, chosen: r.hooks[0].text, source: offline ? "offline" : "ai" },
      message: offline ? "No AI model answered, so Outlly's built-in writer made the hooks from your words." : `Wrote ${r.hooks.length} hooks. Using the first: "${r.hooks[0].text}".`,
    };
  },
};

export type WriterContext = { voice: string; banned: string[] };

/** The creator's voice, their brand tone and every do-not-say rule they wrote, for the caption writer. */
export async function writerContext(ownerId: string, about?: string, platforms?: Platform[]): Promise<WriterContext> {
  const [voice, brand, rules] = await Promise.all([
    // R1549: the voice note already carries the brand kit (tone, audience, pillars, never-say words).
    voiceFor(ownerId, { about, platforms }).catch(() => ""),
    getBrandProfile(ownerId, "").catch(() => null),
    db.agentKnowledge.findMany({ where: { ownerId, active: true, deletedAt: null, kind: { in: ["prohibited", "avoid"] } }, orderBy: { updatedAt: "desc" }, take: 50, select: { title: true, body: true } }),
  ]);
  const lines: string[] = [];
  const banned = [...(brand?.avoid ?? []), ...rules.map((r) => r.title)].map((s) => s.trim()).filter((s) => s.length >= 2);
  if (banned.length) lines.push(`Never use these words or topics: ${banned.slice(0, 40).join("; ")}.`);
  for (const r of rules.slice(0, 20)) if (r.body.trim()) lines.push(`Rule: ${r.body.trim().slice(0, 200)}`);
  return { voice: voice + (lines.length ? `\n\n## The creator's own rules\n${lines.join("\n")}` : ""), banned };
}

/** Do-not-say words that still made it into a caption: shown to the creator, never silently edited. */
export function bannedHits(items: Pick<PlatformCopy, "platform" | "title" | "caption" | "description" | "hashtags">[], banned: string[]) {
  const out: { platform: Platform; word: string }[] = [];
  for (const it of items) {
    const text = [it.title, it.caption, it.description, it.hashtags].filter(Boolean).join(" ").toLowerCase();
    for (const w of banned) if (text.includes(w.toLowerCase())) out.push({ platform: it.platform, word: w });
  }
  return out;
}

const copyItem = (c: PlatformCopy) => ({ platform: c.platform, title: c.title ?? null, caption: c.caption ?? null, description: c.description ?? null, hashtags: c.hashtags ?? null });

async function writeCopy(ctx: ToolCtx, text: string, platforms: Platform[], extra: { seen?: string | null; duration?: number | null }, what: string): Promise<ToolResult> {
  const w = await writerContext(ctx.ownerId, text, platforms);
  const input = { text, platforms, duration: extra.duration ?? null, seen: extra.seen ?? undefined, longForm: (extra.duration ?? 0) > 180 };
  const { value, blocked } = await chargedAi(ctx, () => adaptCaptions(input, { voice: w.voice, ...meter(ctx) }), (v) => v.source === "ai");
  const items = value?.items.length ? value.items : offlineAdapt(text, platforms, { longForm: input.longForm });
  const source = value?.source === "ai" ? "ai" : "offline";
  if (!items.length) return blocked ? fromError(blocked, `${what} could not be written.`) : { outcome: "failed", message: `${what} could not be written.` };
  const warnings = bannedHits(items, w.banned);
  const names = platforms.map((p) => PLATFORM_META[p].name).join(", ");
  const why = source === "offline" ? ` No AI model answered${blocked ? ` (${blocked.message})` : ""}, so Outlly's built-in writer fitted your words.` : "";
  const warn = warnings.length ? ` Check before posting: it uses ${[...new Set(warnings.map((x) => `"${x.word}"`))].join(", ")}, which you asked to avoid.` : "";
  return { outcome: "ok", output: { core: value?.core ?? text.split("\n")[0].slice(0, 200), items: items.map(copyItem), source, warnings }, message: `Wrote captions for ${names}.${why}${warn}` };
}

const captionInput = z.object({
  platforms: platformsInput,
  text: z.string().trim().min(1).max(5000).optional(),
  /** R1602: one version per language, combined per platform ("Telugu and English"); absent = the video's language and the creator's plan. */
  languages: z.array(z.string().max(20).regex(LANG_RE)).min(2).max(3).optional(),
});

/** The file the earlier steps worked on (analyze_video's output), newest first. */
function depMediaId(ctx: Pick<ToolCtx, "deps">): string | null {
  for (const v of Object.values(ctx.deps ?? {}).reverse()) if (v && typeof v === "object" && typeof (v as { mediaId?: unknown }).mediaId === "string") return (v as { mediaId: string }).mediaId;
  return null;
}

/**
 * R1602: the planner's captions in the video's languages, the way Create writes them (lib/captions/post-captions):
 * asked for ("in Telugu and English"), or the creator's plan (bilingual by default) on a video whose language is known
 * and is not English. One AI request. Null = one language is enough, or the versions didn't come: the usual writer runs.
 */
async function versionCopy(ctx: ToolCtx, text: string, platforms: Platform[], seen: string | null | undefined, asked?: string[]): Promise<ToolResult | null> {
  const mediaId = depMediaId(ctx);
  let languages: string[] = [];
  let plan: CaptionPlan = { mode: "bilingual" };
  if (asked && asked.length > 1) languages = (await resolveLanguages(ctx.ownerId, asked, mediaId, text)).languages;
  else if (mediaId) {
    const known = await knownLanguage(ctx.ownerId, mediaId).catch(() => null);
    if (known && !needsPick(known.det)) {
      plan = (await readPrefs(ctx.ownerId)).plan;
      languages = planVersions(plan, mainLanguage(known.det));
    }
  }
  if (languages.length < 2) return null;
  // R1607: the "Both" places get the AI's one mixed caption, written in the same request.
  const w = await writeVersionCopy(ctx.ownerId, { languages, sources: { seen: seen ?? null, story: text }, platforms, plan, merge: true }, { chargeAs: "agent", now: ctx.now, timeoutMs: 30_000 });
  if (ctx.runId) await db.agentRun.updateMany({ where: { id: ctx.runId, ownerId: ctx.ownerId }, data: { aiCalls: { increment: 1 } } }).catch(() => {});
  if (!w.ok) return w.blocked ? fromError(w.blocked, "The captions could not be written.") : null;
  const items = w.copies.map((c) => ({ platform: c.platform, title: null, caption: c.caption, description: quickFields(c.platform).body === "description" ? c.caption : null, hashtags: c.hashtags || null }));
  const { banned } = await writerContext(ctx.ownerId, text, platforms);
  const warnings = bannedHits(items.map((i) => ({ ...i, title: undefined, description: i.description ?? undefined, hashtags: i.hashtags ?? "" })), banned);
  const names = platforms.map((p) => PLATFORM_META[p].name).join(", ");
  const langs = w.versions.map((v) => languageName(v.lang)).join(" and ");
  const warn = warnings.length ? ` Check before posting: it uses ${[...new Set(warnings.map((x) => `"${x.word}"`))].join(", ")}, which you asked to avoid.` : "";
  return { outcome: "ok", output: { core: (w.versions[0]?.text ?? text).split("\n")[0]!.slice(0, 200), items, source: "ai", warnings, versions: w.versions, ...(w.merged ? { merged: w.merged.text } : {}) }, message: `Wrote captions in ${langs} for ${names}.${warn}` };
}
type CaptionInput = z.infer<typeof captionInput>;

const generateCaption: AgentTool<CaptionInput> = {
  name: "generate_caption",
  category: "content",
  title: "Write captions",
  description: "Writes a caption for each platform from the creator's words, the analysis and the chosen hook, in the creator's voice and brand rules.",
  input: captionInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 40_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const s = depStory(ctx);
    const text = input.text ?? (s ? [s.hook, s.story].filter((x, i, a) => x && a.indexOf(x) === i).join("\n\n") : "");
    if (!text.trim()) return { outcome: "needs_info", message: "I need a few words about the post to write captions.", question: "What should the caption say? A sentence about the video is enough." };
    const versions = await versionCopy(ctx, text, input.platforms, s?.seen, input.languages);
    if (versions) return versions;
    return writeCopy(ctx, text, input.platforms, { seen: s?.seen, duration: s?.duration }, "The captions");
  },
};

const adaptCaption: AgentTool<CaptionInput> = {
  name: "adapt_caption_for_platform",
  category: "content",
  title: "Fit the caption to each platform",
  description: "Rewrites one caption (given, or from the caption step) for each platform without changing what it says.",
  input: captionInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 40_000,
  maxAttempts: 2,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const prev = depCaptions(ctx);
    const s = depStory(ctx);
    const text = input.text ?? prev?.core ?? prev?.items.find((i) => i.caption?.trim())?.caption ?? s?.story ?? "";
    if (!text.trim()) return { outcome: "needs_info", message: "I need the caption you want adapted.", question: "Paste the caption you want me to fit to each platform." };
    return writeCopy(ctx, text, input.platforms, { seen: s?.seen, duration: s?.duration }, "The adapted captions");
  },
};

const hashtagInput = z.object({ platforms: platformsInput.optional(), text: z.string().trim().min(1).max(5000).optional() });

const generateHashtags: AgentTool<z.infer<typeof hashtagInput>> = {
  name: "generate_hashtags",
  category: "content",
  title: "Pick hashtags",
  description: "Takes the hashtags from the captions already written (or from the given words). No extra AI call.",
  input: hashtagInput,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 5_000,
  maxAttempts: 1,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(ctx, input) {
    const prev = depCaptions(ctx);
    const byPlatform: Partial<Record<Platform, string>> = {};
    if (prev) for (const i of prev.items) if (!input.platforms || input.platforms.includes(i.platform)) byPlatform[i.platform] = (i.hashtags ?? "").trim();
    const want = input.platforms ?? (prev?.items.map((i) => i.platform) ?? []);
    const missing = want.filter((p) => !byPlatform[p]);
    const text = input.text ?? prev?.core ?? depStory(ctx)?.story ?? "";
    if (missing.length && text.trim()) for (const c of offlineAdapt(text, missing)) byPlatform[c.platform] = c.hashtags.trim();
    const found = Object.entries(byPlatform).filter(([, v]) => v);
    if (!found.length) return { outcome: "needs_info", message: "There are no captions or words to take hashtags from yet.", question: "What are the main words or topics of this post?" };
    return { outcome: "ok", output: { byPlatform }, message: `Picked hashtags for ${found.map(([p]) => PLATFORM_META[p as Platform].name).join(", ")} from the captions.` };
  },
};

const optionalMedia = z.object({ mediaId: idInput.optional(), postId: idInput.optional() });

const editorLink = (i: { mediaId?: string; postId?: string }) => (i.postId ? `/create?post=${i.postId}` : i.mediaId ? `/create?media=${i.mediaId}` : "/create");

const generateSubtitles: AgentTool<z.infer<typeof optionalMedia>> = {
  name: "generate_subtitles",
  category: "content",
  title: "Subtitles",
  description: "Not done by the agent: subtitles are made in Create's caption editor, which listens to the video in your browser.",
  input: optionalMedia,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 2_000,
  maxAttempts: 1,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(_ctx, input) {
    const link = editorLink(input);
    return { outcome: "not_supported", output: { link, label: "Open the caption editor" }, message: "The agent cannot add subtitles on its own yet. Create's caption editor makes them from the video's speech: open it from this link." };
  },
};

const generateThumbnail: AgentTool<z.infer<typeof optionalMedia>> = {
  name: "generate_thumbnail",
  category: "content",
  title: "Thumbnail",
  description: "Not done by the agent: Outlly does not generate images. The cover picker in Create lets you choose a frame.",
  input: optionalMedia,
  risk: "none",
  sideEffect: "none",
  approval: "never",
  timeoutMs: 2_000,
  maxAttempts: 1,
  idempotent: true,
  cancellable: true,
  available: always,
  async run(_ctx, input) {
    const link = editorLink(input);
    return { outcome: "not_supported", output: { link, label: "Pick a cover" }, message: "Outlly does not make thumbnail images. You can pick a frame of the video as the cover in Create." };
  },
};

const CLIP_WAIT_MS = 24 * 3600_000;

function clipperTool(name: "detect_video_moments" | "generate_short_clips", title: string, description: string): AgentTool<MediaInput> {
  const wantClips = name === "generate_short_clips";
  return {
    name,
    category: "content",
    title,
    description,
    input: mediaInput,
    risk: "none",
    sideEffect: "internal",
    approval: "never",
    timeoutMs: 20_000,
    maxAttempts: 3,
    idempotent: true,
    cancellable: true,
    available: always,
    async run(ctx, { mediaId }) {
      try {
        const { job } = await asCreator(ctx, (u) => createJob(ctx.ownerId, { mediaId, clientKey: `agent:${ctx.stepId}` }, { id: ctx.actorId || u.id, role: u.role }));
        const link = `/clipper?job=${job.id}`;
        const output = { jobId: job.id, mediaId, link, phase: job.phase, counts: job.counts };
        if (job.status === "failed" || job.phase === "failed") return { outcome: "failed", output, message: `The Clipper job stopped: ${job.error ?? "it failed"}. No clips were made.` };
        if (job.status === "cancelled" || job.phase === "cancelled") return { outcome: "failed", output, message: "The Clipper job was cancelled. No clips were made." };
        if (wantClips ? job.counts.rendered > 0 : job.counts.candidates > 0) {
          return wantClips
            ? { outcome: "ok", output, message: `The Clipper made ${job.counts.rendered} ${job.counts.rendered === 1 ? "clip" : "clips"}. Review them in the Clipper.` }
            : { outcome: "ok", output, message: `The Clipper found ${job.counts.candidates} possible ${job.counts.candidates === 1 ? "moment" : "moments"}. Pick the ones you want in the Clipper.` };
        }
        if (ctx.now.getTime() - new Date(job.createdAt).getTime() > CLIP_WAIT_MS) return { outcome: "failed", output, message: "Nothing came back from the Clipper within a day, so I stopped waiting. No clips were made." };
        return { outcome: "waiting", output, retryAfterMs: 5 * 60_000, message: "Opened a Clipper job for this video. Open the Clipper so it can listen to the video and find the moments: no clips exist yet." };
      } catch (e) {
        return fromError(e, "The Clipper job could not be started.");
      }
    },
  };
}

export const contentTools: AgentTool<any, any>[] = [
  analyzeVideo,
  analyzeImage,
  generateHook,
  generateCaption,
  adaptCaption,
  generateHashtags,
  generateSubtitles,
  generateThumbnail,
  clipperTool("detect_video_moments", "Find the best moments", "Hands the video to the Clipper, which finds the strongest moments. You pick them there."),
  clipperTool("generate_short_clips", "Make short clips", "Hands the video to the Clipper to cut short clips. The agent reports them only once the Clipper made them."),
];
