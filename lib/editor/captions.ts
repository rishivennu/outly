import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "../db";
import { HttpError } from "../http";
import { canReachMedia } from "../media/reach";
import { chargeRun, transcribeWav } from "../ai/transcribe";
import { activeAiGrant } from "../ai/entitlements";
import { assertAiCaptions, assertCaptionVideo } from "../billing/entitlements";
import { LANG_RE } from "../captions/languages";
import { rememberHeard } from "../captions/multilingual";
import type { Word } from "../captions/subtitle-engine";
import { type ProjectDoc, parseDoc } from "./doc-core";
import { sourceWindow } from "./media-assist-core";
import {
  CAPTION_CLIPS_MAX, CAPTION_POSITIONS, CAPTION_PRESETS, type CaptionPlan, type CaptionPosition, type CaptionPreset, type CaptionSet, type ChunkWords, type LineRules,
  applyCaptions, captionPlan, captionSets, captionStyle, captionTargets, captionTransform, linesFromParts, wavIsSilent,
} from "./ai-core";
import { type SoundFile, captionAudio, soundInfo } from "./caption-audio";
import { type ProjectView, updateProject } from "./projects";

/**
 * R1567: auto captions for the Editor. A run listens to the clips of ONE library file in the saved project, a part
 * (about a minute) at a time: the sound is read on this server (lib/editor/caption-audio.ts), sent to Caption
 * Studio's transcriber (lib/ai/transcribe.ts) and charged exactly as Caption Studio charges: the plan's "AI captions
 * on N videos a month" allowance per file (ref "editor:<mediaId>"), a chunk slot per part, one AI request per run
 * plus one per CHUNKS_PER_CAPTION_VIDEO parts, and transcription minutes on the cost meter. A part that fails gives
 * its slot back; a silent part is never sent and never charged.
 *
 * Two ways in. `captionPart` answers one part's words (source seconds) and changes nothing: the Editor stitches the
 * parts and puts the captions on the timeline itself, as one Undo step. `captionProject` hears every part and saves
 * the captions into the project (for the agent and API callers), for short videos only.
 */

const RUN_RE = /^[A-Za-z0-9-]{8,64}$/;
/** Each part's model tries end this long after the part starts, as in Caption Studio's route. */
const PART_BUDGET_MS = 55_000;
/** The most parts `captionProject` hears in one call: one request has to answer before a proxy gives up on it. */
export const CAPTION_APPLY_PARTS = 4;
const APPLY_BUDGET_MS = 85_000;

const Lang = z
  .string()
  .trim()
  .max(20)
  .refine((v) => v === "" || v === "auto" || LANG_RE.test(v), "Pick the spoken language from the list.");

export const CaptionsBody = z
  .object({
    clipIds: z.array(z.string().min(1).max(64)).min(1, "Pick a video or sound clip to caption.").max(CAPTION_CLIPS_MAX, `Caption at most ${CAPTION_CLIPS_MAX} clips at a time.`),
    /** Which part to hear (0 = the first). The answer says how many there are. */
    chunk: z.number().int().min(0).max(500).optional(),
    /** One id per "make captions" press, shared by its parts and their retries, so the run is charged once. */
    run: z.string().regex(RUN_RE, "A run id is 8 to 64 letters, digits or dashes.").optional(),
    lang: Lang.optional(),
    /** true: hear every part and save the captions into the project (short videos only). */
    apply: z.boolean().optional(),
    preset: z.enum(CAPTION_PRESETS).optional(),
    position: z.enum(CAPTION_POSITIONS).optional(),
  })
  .strict();
export type CaptionsInput = z.infer<typeof CaptionsBody>;

export type Who = { ownerId: string; actorId: string };
/** What the work is done with. Tests swap these for canned answers; the product never does. */
export type CaptionDeps = { audio?: typeof captionAudio; info?: typeof soundInfo; transcribe?: typeof transcribeWav };

type Loaded = { revision: number; doc: ProjectDoc; plan: CaptionPlan; media: SoundFile };

async function savedDoc(ownerId: string, projectId: string): Promise<{ revision: number; doc: ProjectDoc }> {
  const p = await db.editorProject.findFirst({ where: { id: projectId, ownerId, deletedAt: null }, select: { doc: true, revision: true } });
  if (!p) throw new HttpError(404, "We couldn't find that project.", "NOT_FOUND");
  const parsed = parseDoc(p.doc);
  if (!parsed.ok) throw new HttpError(400, "This project can't be read. Open it in the Editor and save it again.", "BAD_DOC");
  return { revision: p.revision, doc: parsed.doc };
}

/** The saved project's clips and their file, owner and workspace checked, and the parts to hear. */
async function load(ownerId: string, projectId: string, clipIds: readonly string[], deps: CaptionDeps, saved?: { revision: number; doc: ProjectDoc }): Promise<Loaded> {
  const { revision, doc } = saved ?? (await savedDoc(ownerId, projectId));
  const rough = captionPlan(doc, clipIds, (c) => sourceWindow(c, null));
  if (!rough.ok) throw new HttpError(rough.code === "NO_CLIP" ? 404 : 400, rough.error, rough.code);
  const m = await db.media.findFirst({ where: { id: rough.mediaId, userId: ownerId, deletedAt: null } });
  if (!m || !(await canReachMedia(ownerId, m))) throw new HttpError(400, "This clip's file is no longer in your library.", "EXPORT_FILE_MISSING");
  if (m.status !== "ready" || m.originalGoneAt) throw new HttpError(400, "This clip's file can't be read right now.", "NOT_READY");
  const info = await (deps.info ?? soundInfo)(m);
  if (!info.hasAudio) throw new HttpError(400, "That clip has no sound to caption.", "NO_AUDIO");
  const plan = captionPlan(doc, clipIds, (c) => sourceWindow(c, info.durationUs));
  if (!plan.ok) throw new HttpError(400, plan.error, plan.code);
  return { revision, doc, plan, media: m };
}

/** The plan gate, before any file is read: a studio without AI captions never makes the server work. */
async function gate(ownerId: string) {
  if (!(await activeAiGrant(ownerId, "transcription"))) await assertAiCaptions(ownerId);
}

export type CaptionPart = {
  mediaId: string;
  chunk: { index: number; from: number; to: number };
  /** How many parts this run has. */
  chunks: number;
  /** Seconds of the source file. */
  words: Word[];
  language: string;
  lines: LineRules | null;
  /** Nothing was heard in this part, so it was not sent and not charged. */
  silent: boolean;
};

async function hear(who: Who, l: Loaded, index: number, o: { run: string; lang: string; signal?: AbortSignal; deadline?: number }, deps: CaptionDeps): Promise<CaptionPart> {
  const chunk = l.plan.chunks[index];
  if (!chunk) throw new HttpError(400, `This run has ${l.plan.chunks.length} ${l.plan.chunks.length === 1 ? "part" : "parts"}. Ask for one of them.`, "BAD_CHUNK");
  const base = { mediaId: l.media.id, chunk: { index: chunk.index, from: chunk.from, to: chunk.to }, chunks: l.plan.chunks.length };
  const wav = await (deps.audio ?? captionAudio)(l.media, chunk.offset, chunk.duration, o.signal);
  if (wavIsSilent(wav)) return { ...base, words: [], language: "", lines: null, silent: true };
  // The same charge as POST /api/ai/transcribe: metering last, just before the model call, keyed by audio the server hashed itself.
  const h = createHash("sha256").update(new Uint8Array(wav)).digest("hex").slice(0, 16);
  const ref = `editor:${l.media.id}`;
  const now = new Date();
  const slot = await assertCaptionVideo(who.ownerId, ref, now, o.run ? `${o.run}:${chunk.index}:${h}` : "");
  try {
    await chargeRun(who.actorId, ref, o.run, chunk.duration, now, h);
    const t = await (deps.transcribe ?? transcribeWav)(wav, chunk.offset, chunk.duration, { lang: o.lang, signal: o.signal, payer: who.actorId, deadline: Math.min(Date.now() + PART_BUDGET_MS, o.deadline ?? Infinity), ...(o.run ? { runKey: `${who.ownerId}|${ref}|${o.run}` } : {}) });
    return { ...base, words: t.words, language: t.language, lines: t.lines, silent: false };
  } catch (e) {
    // Over a cap, or the model failed: no captions came back, so the slot goes back.
    await slot.release().catch((err) => console.error("[editor-captions] release", err));
    throw e;
  }
}

const langOf = (v: string | undefined) => (!v || v === "auto" ? "" : v);

/** One part's words. Changes nothing in the project. */
export async function captionPart(who: Who, projectId: string, body: CaptionsInput, deps: CaptionDeps = {}, signal?: AbortSignal): Promise<CaptionPart> {
  const l = await load(who.ownerId, projectId, body.clipIds, deps);
  await gate(who.ownerId);
  const r = await hear(who, l, body.chunk ?? 0, { run: body.run ?? "", lang: langOf(body.lang), signal }, deps);
  // R1602: the first part heard tells the file's language to every other surface (never over a known one).
  if (r.chunk.index === 0 && r.words.length) await rememberHeard(who.ownerId, r.mediaId, r.words.map((w) => w.w).join(" "), r.language || null).catch((e) => console.error("[editor-captions] language", e));
  return r;
}

export type CaptionApply = { project: ProjectView; added: number; language: string; parts: number; clipIds: string[] };

/**
 * Captions for a saved project, heard and saved in one call: the given clips (of one file), or every video clip when
 * none are given. Short videos only (CAPTION_APPLY_PARTS parts, about four minutes of sound): longer ones go part by
 * part from the Editor's Captions tab. The project's revision moves on by one; a project changed meanwhile is a 409.
 */
export async function captionProject(who: Who, projectId: string, input: { clipIds?: string[]; lang?: string; preset?: CaptionPreset; position?: CaptionPosition; run?: string }, deps: CaptionDeps = {}, signal?: AbortSignal): Promise<CaptionApply> {
  const started = Date.now();
  const saved = await savedDoc(who.ownerId, projectId);
  const groups = input.clipIds?.length ? [{ clipIds: input.clipIds }] : captionTargets(saved.doc, []);
  if (!groups.length) throw new HttpError(400, "This project has no video or sound clip to caption.", "BAD_CLIP");
  const loaded: Loaded[] = [];
  for (const g of groups) loaded.push(await load(who.ownerId, projectId, g.clipIds, deps, saved));
  const parts = loaded.reduce((n, l) => n + l.plan.chunks.length, 0);
  if (parts > CAPTION_APPLY_PARTS) {
    throw new HttpError(400, `That is about ${parts} minutes of sound. One request captions up to about ${CAPTION_APPLY_PARTS} minutes: open the project in the Editor and use the Captions tab, which works through longer videos part by part.`, "TOO_LONG");
  }
  await gate(who.ownerId);
  const run = input.run && RUN_RE.test(input.run) ? input.run : randomUUID();
  const deadline = started + APPLY_BUDGET_MS;
  const sets: CaptionSet[] = [];
  let language = "";
  for (const l of loaded) {
    const got: ChunkWords[] = [];
    let lines: LineRules | null = null;
    for (const c of l.plan.chunks) {
      if (Date.now() > deadline - 5_000) throw new HttpError(504, "That took too long. Try again: the parts already heard are not charged twice.", "TIMEOUT");
      const r = await hear(who, l, c.index, { run, lang: langOf(input.lang), signal, deadline }, deps);
      got.push({ from: r.chunk.from, to: r.chunk.to, words: r.words });
      if (c.index === l.plan.chunks[0]?.index && r.words.length) await rememberHeard(who.ownerId, r.mediaId, r.words.map((w) => w.w).join(" "), r.language || null).catch((e) => console.error("[editor-captions] language", e));
      lines ??= r.lines;
      language ||= r.language;
    }
    sets.push(...captionSets(l.plan.pieces, linesFromParts(got, lines ?? {})));
  }
  const preset = input.preset ?? "clean";
  const kit = preset === "brand" ? await import("./brand").then((m) => m.getBrandKit(who.ownerId)) : null;
  const r = applyCaptions(saved.doc, sets, { style: captionStyle(preset, saved.doc.canvas, kit), transform: captionTransform(input.position ?? "bottom", saved.doc.canvas) });
  if (!r.ok) throw new HttpError(400, r.error, "NO_CAPTIONS");
  const project = await updateProject(who.ownerId, projectId, { doc: r.doc, revision: saved.revision }, { id: who.actorId });
  return { project, added: r.ids.length, language, parts, clipIds: sets.map((s) => s.clipId) };
}
