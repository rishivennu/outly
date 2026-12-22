import "server-only";
import { z } from "zod";
import { HttpError } from "../../http";
import { savePost } from "../../posts/compose";
import { CAPTION_POSITIONS, CAPTION_PRESETS, applyReframe, applySilence, rangesTotalUs, reframeSummary } from "../../editor/ai-core";
import { type CaptionDeps, captionProject } from "../../editor/captions";
import { ASPECTS, FPS, NAME_MAX, type Fps, type ProjectDoc } from "../../editor/doc-core";
import { createExport, getExport } from "../../editor/export";
import { findSilence, suggestReframe } from "../../editor/media-assist";
import { createProject, getProject, updateProject } from "../../editor/projects";
import { assertEditor } from "../../editor/switch";
import type { Who } from "../posts";
import type { Risk } from "../task-core";
import { asCreator } from "./common";

/**
 * R1567: the Editor's tools for the agent. Each one is a typed contract over the same services the Editor's own
 * screen and API use (lib/editor/**), so a tool can't do anything a creator couldn't do by hand: every read and
 * write is scoped to the studio, a closed Editor answers NOT_FOUND, captions are charged as captions are everywhere
 * else and exports use the plan's export minutes. Nothing here publishes.
 *
 * These are not planner tools and no task routes to them yet: they are registered so the agent's task layer can
 * call them by name once it understands editing requests. Ids (project, clip, export) must come from an earlier
 * tool result (create_editing_project, open_editing_project, render_video), never from a model's own words.
 */

export type EditorWho = Pick<Who, "ownerId" | "actorId">;
export type EditorCtx = { taskId: string | null; conversationId: string | null };

export type EditorTool<I = unknown, O = unknown> = {
  name: string;
  description: string;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  permission: "editor:read" | "editor:write" | "posts:write";
  /** The plan perk it needs. */
  plan: "agent";
  risk: Risk;
  /**
   * none: runs straight away. ask: it changes a project or spends an allowance, so the creator says yes first. The
   * two that cut or crop (apply_smart_cuts, reframe_video) only look unless `apply` is true: call once to show what
   * would change, then again with `apply: true` after the yes.
   */
  confirmation: "none" | "ask";
  /** The same input twice gives the same result and no second change. */
  idempotent: boolean;
  /** Error codes it can answer with (HttpError.code). */
  errors: string[];
  run(who: EditorWho, input: I, ctx: EditorCtx): Promise<O>;
};

/** What the tools reach the machine through, so a test can stand in for ffmpeg and the transcriber. */
export type EditorToolDeps = { captions?: CaptionDeps; findSilence?: typeof findSilence; suggestReframe?: typeof suggestReframe };

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const link = (projectId: string) => `/editor/${encodeURIComponent(projectId)}`;
const ms = (us: number) => Math.round(us / 1000);
const actor = (who: EditorWho) => ({ id: who.actorId || who.ownerId });
/** The most clips open_editing_project lists; a longer timeline says how many it left out. */
export const OPEN_CLIPS_MAX = 200;

const ProjectOut = z.object({ projectId: z.string(), name: z.string(), aspect: z.string(), durationMs: z.number().int(), clips: z.number().int(), revision: z.number().int(), link: z.string() });
type ProjectOut = z.infer<typeof ProjectOut>;
const projectOut = (p: { id: string; name: string; aspect: string; durationMs: number; clips: number; revision: number }): ProjectOut => ({ projectId: p.id, name: p.name, aspect: p.aspect, durationMs: p.durationMs, clips: p.clips, revision: p.revision, link: link(p.id) });

const ClipLine = z.object({ id: z.string(), track: z.string(), kind: z.string(), startMs: z.number().int(), durationMs: z.number().int(), label: z.string(), mediaId: z.string().nullable(), captionOf: z.string().nullable() });

function clipLines(doc: ProjectDoc): z.infer<typeof ClipLine>[] {
  return doc.tracks.flatMap((t) => t.clips.map((c) => ({ id: c.id, track: t.id, kind: c.kind, startMs: ms(c.start), durationMs: ms(c.dur), label: (c.name ?? c.text ?? "").slice(0, 80), mediaId: c.mediaId ?? null, captionOf: c.captionOf ?? null })));
}

/** The saved project twice, around a scan: a timeline saved in between would put the scan's times in the wrong place. */
async function unchanged(ownerId: string, projectId: string, before: number) {
  const now = await getProject(ownerId, projectId);
  if (now.revision !== before) throw new HttpError(409, "The project was saved while it was being looked at. Try again.", "STALE_REVISION");
  return now;
}

const CreateIn = z
  .object({
    name: z.string().trim().min(1).max(NAME_MAX).optional(),
    aspect: z.enum(ASPECTS).optional(),
    fps: z.custom<Fps>((v) => typeof v === "number" && (FPS as readonly number[]).includes(v), "Pick 24, 25, 30, 50 or 60 frames a second.").optional(),
    /** A video or photo in the library to start from. */
    mediaId: id.optional(),
    /** The same key returns the same project, so a retry never makes a second one. */
    clientKey: id.optional(),
  })
  .strict();

const SilenceOut = z.object({ projectId: z.string(), clipId: z.string(), ranges: z.array(z.object({ startMs: z.number().int(), endMs: z.number().int() })), savedMs: z.number().int(), applied: z.boolean(), pieces: z.array(z.string()), revision: z.number().int(), link: z.string() });
const ReframeOut = z.object({ projectId: z.string(), clipId: z.string(), pieces: z.number().int(), summary: z.string(), note: z.string(), facesSeen: z.number().int(), applied: z.boolean(), clipIds: z.array(z.string()), revision: z.number().int(), link: z.string() });
const RenderOut = z.object({ exportId: z.string(), projectId: z.string(), status: z.string(), stage: z.string(), progress: z.number(), error: z.string().nullable(), mediaId: z.string().nullable(), downloadUrl: z.string().nullable(), durationMs: z.number().int(), minutes: z.number() });
const renderOut = (e: Awaited<ReturnType<typeof getExport>>): z.infer<typeof RenderOut> => ({ exportId: e.id, projectId: e.projectId, status: e.status, stage: e.stage, progress: e.progress, error: e.error, mediaId: e.mediaId, downloadUrl: e.downloadUrl, durationMs: e.durationMs, minutes: e.minutes });

/** The key a post made from an export is saved under, so asking twice opens the same draft. */
export const exportPostKey = (exportId: string) => `editor_${exportId}`.slice(0, 64);

export function makeEditorTools(deps: EditorToolDeps = {}): EditorTool<any, any>[] {
  const scanSilence = deps.findSilence ?? findSilence;
  const scanReframe = deps.suggestReframe ?? suggestReframe;

  const create: EditorTool<z.infer<typeof CreateIn>, ProjectOut & { created: boolean }> = {
    name: "create_editing_project",
    description: "Starts an Editor project: empty in a shape (9:16 by default), or from one video or photo in the library, shaped like that file. Send a clientKey so a retry returns the same project.",
    input: CreateIn,
    output: ProjectOut.extend({ created: z.boolean() }),
    permission: "editor:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "none",
    idempotent: false,
    errors: ["NOT_FOUND", "TOO_MANY", "DELETED", "TRASHED", "NOT_READY", "ORIGINAL_GONE", "BAD_FILE"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const r = await createProject(who.ownerId, actor(who), input);
      return { ...projectOut(r.project), created: r.created };
    },
  };

  const open: EditorTool<{ projectId: string }, ProjectOut & { lines: z.infer<typeof ClipLine>[]; more: number; missingFiles: number }> = {
    name: "open_editing_project",
    description: "Reads one Editor project: its name, shape, length and the clips on its timeline with their ids (up to 200), for the tools that work on one clip. Changes nothing.",
    input: z.object({ projectId: id }).strict(),
    output: ProjectOut.extend({ lines: z.array(ClipLine), more: z.number().int(), missingFiles: z.number().int() }),
    permission: "editor:read",
    plan: "agent",
    risk: "read",
    confirmation: "none",
    idempotent: true,
    errors: ["NOT_FOUND"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const p = await getProject(who.ownerId, input.projectId);
      const lines = clipLines(p.doc);
      return { ...projectOut(p), lines: lines.slice(0, OPEN_CLIPS_MAX), more: Math.max(0, lines.length - OPEN_CLIPS_MAX), missingFiles: p.missing.length };
    },
  };

  const CaptionsIn = z.object({ projectId: id, clipIds: z.array(id).min(1).max(50).optional(), lang: z.string().trim().max(12).optional(), preset: z.enum(CAPTION_PRESETS).optional(), position: z.enum(CAPTION_POSITIONS).optional() }).strict();
  const captions: EditorTool<z.infer<typeof CaptionsIn>, ProjectOut & { added: number; language: string; parts: number }> = {
    name: "generate_video_captions",
    description: "Listens to a saved project's video and saves what is said as text clips on a Captions track, replacing only the captions those clips already had. Without clipIds it captions every video clip, which can be more than one file; clipIds must all be clips of one file. Up to about four minutes of sound per call. Charged as captions are everywhere else: each video file it listens to counts once a month against the plan's AI captions, so say how many files there are when asking for the yes.",
    input: CaptionsIn,
    output: ProjectOut.extend({ added: z.number().int(), language: z.string(), parts: z.number().int() }),
    permission: "editor:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "ask",
    idempotent: false,
    errors: ["NOT_FOUND", "BAD_DOC", "BAD_CLIP", "NO_AUDIO", "NOT_READY", "EXPORT_FILE_MISSING", "TOO_LONG", "NO_CAPTIONS", "STALE_REVISION", "TIMEOUT", "PLAN_LIMIT"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const { projectId, ...rest } = input;
      // Each call is its own run, charged as one press of "Make captions" is.
      const r = await captionProject({ ownerId: who.ownerId, actorId: actor(who).id }, projectId, rest, deps.captions ?? {});
      return { ...projectOut(r.project), added: r.added, language: r.language, parts: r.parts };
    },
  };

  const CutsIn = z.object({ projectId: id, clipId: id, noiseDb: z.number().optional(), minMs: z.number().int().optional(), apply: z.boolean().optional() }).strict();
  const cuts: EditorTool<z.infer<typeof CutsIn>, z.infer<typeof SilenceOut>> = {
    name: "apply_smart_cuts",
    description: "Finds the quiet parts of one video or sound clip in a saved project. Without apply it only reports them (times on the timeline and the time they add up to). With apply: true it cuts them out and closes the gaps on that track, saved as a new version of the project (History in the Editor takes it back).",
    input: CutsIn,
    output: SilenceOut,
    permission: "editor:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "ask",
    idempotent: false,
    errors: ["NOT_FOUND", "NO_CLIP", "BAD_CLIP", "TOO_LONG", "NO_FFMPEG", "SCAN_FAILED", "STALE_REVISION", "NOTHING_TO_CUT"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const before = await getProject(who.ownerId, input.projectId);
      const { projectId, apply, ...body } = input;
      const found = await scanSilence(who.ownerId, projectId, body);
      const out = { projectId, clipId: found.clipId, ranges: found.ranges.map((r) => ({ startMs: ms(r.start), endMs: ms(r.end) })), savedMs: ms(rangesTotalUs(found.ranges)), link: link(projectId) };
      if (!apply || !found.ranges.length) return { ...out, applied: false, pieces: [], revision: before.revision };
      const now = await unchanged(who.ownerId, projectId, before.revision);
      const r = applySilence(now.doc, found.clipId, found.ranges);
      if (!r.ok) throw new HttpError(400, r.error, "NOTHING_TO_CUT");
      const saved = await updateProject(who.ownerId, projectId, { doc: r.doc, revision: now.revision }, actor(who));
      return { ...out, applied: true, pieces: r.ids, revision: saved.revision };
    },
  };

  const ReframeIn = z.object({ projectId: id, clipId: id, apply: z.boolean().optional() }).strict();
  const reframe: EditorTool<z.infer<typeof ReframeIn>, z.infer<typeof ReframeOut>> = {
    name: "reframe_video",
    description: "Works out how to frame one video clip for the project's canvas (9:16, 1:1 or 16:9): where the people are, shot by shot. Without apply it only reports the framing. With apply: true it splits the clip where the framing changes and sets each piece's crop, saved as a new version of the project.",
    input: ReframeIn,
    output: ReframeOut,
    permission: "editor:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "ask",
    idempotent: false,
    errors: ["NOT_FOUND", "NO_CLIP", "BAD_CLIP", "BAD_ASPECT", "TOO_LONG", "EXPORT_FILE_TYPE", "SCAN_FAILED", "STALE_REVISION", "NOTHING_TO_REFRAME"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const before = await getProject(who.ownerId, input.projectId);
      const found = await scanReframe(who.ownerId, input.projectId, { clipId: input.clipId });
      const out = { projectId: input.projectId, clipId: found.clipId, pieces: found.pieces.length, summary: found.pieces.length ? reframeSummary(found.pieces) : "", note: found.note, facesSeen: found.facesSeen, link: link(input.projectId) };
      if (!input.apply || !found.pieces.length) return { ...out, applied: false, clipIds: [], revision: before.revision };
      const now = await unchanged(who.ownerId, input.projectId, before.revision);
      const r = applyReframe(now.doc, found.clipId, found.pieces);
      if (!r.ok) throw new HttpError(400, r.error, "NOTHING_TO_REFRAME");
      const saved = await updateProject(who.ownerId, input.projectId, { doc: r.doc, revision: now.revision }, actor(who));
      return { ...out, applied: true, clipIds: r.ids, revision: saved.revision };
    },
  };

  const RenderIn = z.object({ projectId: id, p: z.number().int().optional(), codec: z.enum(["h264", "h265"]).optional(), quality: z.enum(["draft", "standard", "high"]).optional(), idempotencyKey: id.optional() }).strict();
  const render: EditorTool<z.infer<typeof RenderIn>, z.infer<typeof RenderOut> & { created: boolean; minutesLeft: number }> = {
    name: "render_video",
    description: "Queues an export of a saved project as an MP4 (1080p or the plan's largest size by default). It uses the plan's export minutes and takes a while: read get_render_status until it is done. The finished file lands in the Media Library. Send an idempotencyKey so a retry returns the same export.",
    input: RenderIn,
    output: RenderOut.extend({ created: z.boolean(), minutesLeft: z.number() }),
    permission: "editor:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "ask",
    idempotent: false,
    errors: ["NOT_FOUND", "BAD_DOC", "EXPORT_EMPTY", "EXPORT_FILE_MISSING", "EXPORT_SIZE", "EXPORT_SIZE_PLAN", "EXPORT_CODEC", "EXPORT_QUALITY", "EXPORTS_BUSY", "EDITOR_MINUTES", "BAD_IDEMPOTENCY_KEY"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const { projectId, idempotencyKey, ...settings } = input;
      const r = await createExport(who.ownerId, actor(who), projectId, settings, idempotencyKey ?? null);
      return { ...renderOut(r.export), created: r.created, minutesLeft: r.allowance.left };
    },
  };

  const status: EditorTool<{ exportId: string }, z.infer<typeof RenderOut>> = {
    name: "get_render_status",
    description: "Reads one export: waiting, running (with how far), done (with the file's library id and a download address), failed (with why) or canceled. Changes nothing.",
    input: z.object({ exportId: id }).strict(),
    output: RenderOut,
    permission: "editor:read",
    plan: "agent",
    risk: "read",
    confirmation: "none",
    idempotent: true,
    errors: ["NOT_FOUND"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      return renderOut(await getExport(who.ownerId, input.exportId));
    },
  };

  const PostIn = z.object({ exportId: id, title: z.string().trim().max(200).optional() }).strict();
  const post: EditorTool<z.infer<typeof PostIn>, { postId: string; mediaId: string; link: string }> = {
    name: "create_post_from_export",
    description: "Saves a finished export as a draft post in Create, with the exported video as its file and no destinations or captions yet. Nothing is sent. Asking again for the same export opens the same draft.",
    input: PostIn,
    output: z.object({ postId: z.string(), mediaId: z.string(), link: z.string() }),
    permission: "posts:write",
    plan: "agent",
    risk: "reversible",
    confirmation: "none",
    idempotent: true,
    errors: ["NOT_FOUND", "NOT_READY", "FILE_GONE", "ROLE"],
    run: async (who, input) => {
      await assertEditor(who.ownerId);
      const e = await getExport(who.ownerId, input.exportId);
      if (e.status !== "done") throw new HttpError(409, e.status === "failed" || e.status === "canceled" ? "That export didn't finish, so there is no video to post. Export the project again." : "That export is still being made. Try again when it is done.", "NOT_READY");
      const mediaId = e.mediaId;
      if (!mediaId) throw new HttpError(409, "That export's file is no longer in your library. Export the project again.", "FILE_GONE");
      const saved = await asCreator({ ownerId: who.ownerId, actorId: actor(who).id }, (u) => savePost(u, { mediaId, title: input.title || e.name.slice(0, 200) || null, format: "video", targets: [], clientKey: exportPostKey(e.id) }));
      return { postId: saved.post.id, mediaId, link: `/create?post=${encodeURIComponent(saved.post.id)}` };
    },
  };

  return [create, open, captions, cuts, reframe, render, status, post];
}

export const editorTools: EditorTool<any, any>[] = makeEditorTools();
export const EDITOR_TOOL_NAMES = editorTools.map((t) => t.name);
export const getEditorTool = (name: string): EditorTool | null => (editorTools.find((t) => t.name === name) as EditorTool | undefined) ?? null;
