import "server-only";
import { z } from "zod";
import type { EditorBrandKit, EditorTemplate, Media } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { mediaView, ownedMedia } from "../services";
import { canReachMedia } from "../media/reach";
import { BrandKit, EMPTY_BRAND, TEMPLATES_MAX, TemplateName, brandFromRow, docFromTemplate, parseTemplate, templateFacts, templateFromDoc } from "./ai-core";
import { type Fps, type SourceFile, isAspect, isFps, parseDoc } from "./doc-core";
import { type EditorFile, type ProjectView, createProject, placeable, updateProject } from "./projects";

/**
 * R1567: the Editor's brand kit (one per studio: colours, two fonts, a logo photo) and templates (a project's layout
 * and text styles without its files, to start new projects from). Every read and write is scoped to the owner: a
 * kit or template of another studio is not found.
 */

type Actor = { id: string };

/* ------------------------------------------------------------------ brand kit */

export type BrandView = BrandKit & { /** The logo's file as the Editor uses files; null when there is none or it is gone. */ logo: EditorFile | null; updatedAt: string | null };

const isClash = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";

/** A logo is a photo in this studio's library that is there to use. */
async function logoFile(ownerId: string, id: string, strict: boolean): Promise<Media | null> {
  const m = await db.media.findFirst({ where: { id, userId: ownerId, deletedAt: null } });
  const ok = !!m && (await canReachMedia(ownerId, m)) && m.mimeType.startsWith("image/") && m.status === "ready" && !m.originalGoneAt;
  if (ok) return m;
  if (!strict) return null;
  if (m && !m.mimeType.startsWith("image/")) throw new HttpError(400, "A logo is a photo. Pick a PNG or JPEG from your library.", "BAD_FILE");
  throw new HttpError(400, "That photo isn't in your library.", "BAD_FILE");
}

async function fileOf(m: Media): Promise<EditorFile> {
  const v = await mediaView(m);
  return { id: m.id, name: m.originalFilename, kind: "image", duration: null, width: m.width, height: m.height, url: v.url, thumbnailUrl: v.thumbnailUrl };
}

async function view(ownerId: string, row: EditorBrandKit | null): Promise<BrandView> {
  const kit = brandFromRow(row);
  const m = kit.logoMediaId ? await logoFile(ownerId, kit.logoMediaId, false) : null;
  return { ...kit, logoMediaId: m ? m.id : null, logo: m ? await fileOf(m) : null, updatedAt: row ? row.updatedAt.toISOString() : null };
}

/** The studio's kit as plain values (the empty kit when none was saved). */
export async function getBrandKit(ownerId: string): Promise<BrandKit> {
  return brandFromRow(await db.editorBrandKit.findUnique({ where: { ownerId } }));
}

export async function brandView(ownerId: string): Promise<BrandView> {
  return view(ownerId, await db.editorBrandKit.findUnique({ where: { ownerId } }));
}

/** Saves the whole kit (a PUT: what is sent is what is kept). Colours are stored lower-case, each once. */
export async function saveBrandKit(ownerId: string, actor: Actor, body: unknown): Promise<BrandView> {
  const b = BrandKit.safeParse(body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Check the brand kit.", "BAD_REQUEST");
  if (b.data.logoMediaId) await logoFile(ownerId, b.data.logoMediaId, true);
  const data = { colors: JSON.stringify([...new Set(b.data.colors.map((c) => c.toLowerCase()))]), headingFont: b.data.headingFont, bodyFont: b.data.bodyFont, logoMediaId: b.data.logoMediaId, updatedById: actor.id };
  const row = await db.editorBrandKit.upsert({ where: { ownerId }, create: { ownerId, ...data }, update: data }).catch(async (e) => {
    // Two first saves at once: the second finds the first one's row.
    if (!isClash(e)) throw e;
    return db.editorBrandKit.update({ where: { ownerId }, data });
  });
  return view(ownerId, row);
}

export { EMPTY_BRAND };

/* ------------------------------------------------------------------ templates */

export type TemplateView = { id: string; name: string; aspect: string; texts: number; slots: number; durationMs: number; createdAt: string; updatedAt: string };

const tView = (t: EditorTemplate): TemplateView => ({ id: t.id, name: t.name, aspect: t.aspect, texts: t.texts, slots: t.slots, durationMs: t.durationMs, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString() });
const noTemplate = () => new HttpError(404, "We couldn't find that template.", "NOT_FOUND");

async function ownTemplate(ownerId: string, id: string): Promise<EditorTemplate> {
  const t = await db.editorTemplate.findFirst({ where: { id, ownerId } });
  if (!t) throw noTemplate();
  return t;
}

export async function listTemplates(ownerId: string): Promise<{ templates: TemplateView[]; max: number }> {
  const rows = await db.editorTemplate.findMany({ where: { ownerId }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: TEMPLATES_MAX });
  return { templates: rows.map(tView), max: TEMPLATES_MAX };
}

export const SaveTemplateBody = z.object({ projectId: z.string().min(1).max(64), name: TemplateName.optional() }).strict();
export const RenameTemplateBody = z.object({ name: TemplateName }).strict();
export const UseTemplateBody = z
  .object({
    name: TemplateName.optional(),
    /** A video or photo from the library to put in the template's first slot. */
    mediaId: z.string().min(1).max(64).optional(),
    /** Idempotent: the same key returns the same project. */
    clientKey: z.string().min(1).max(64).optional(),
  })
  .strict();

/** Saves the saved project's layout and text styles as a template. Its videos, photos, sound and captions stay behind. */
export async function saveTemplate(ownerId: string, actor: Actor, body: unknown): Promise<TemplateView> {
  const b = SaveTemplateBody.safeParse(body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Check the request.", "BAD_REQUEST");
  const p = await db.editorProject.findFirst({ where: { id: b.data.projectId, ownerId, deletedAt: null } });
  if (!p) throw new HttpError(404, "We couldn't find that project.", "NOT_FOUND");
  const doc = parseDoc(p.doc);
  if (!doc.ok) throw new HttpError(400, "This project can't be read. Open it in the Editor and save it again.", "BAD_DOC");
  const made = templateFromDoc(doc.doc);
  if (!made.ok) throw new HttpError(400, made.error, "BAD_TEMPLATE");
  const count = await db.editorTemplate.count({ where: { ownerId } });
  if (count >= TEMPLATES_MAX) throw new HttpError(409, `You have ${TEMPLATES_MAX} templates, the most one studio keeps. Delete one you no longer use first.`, "TOO_MANY");
  const facts = templateFacts(made.data);
  const t = await db.editorTemplate.create({ data: { ownerId, createdById: actor.id, name: b.data.name ?? p.name, aspect: made.data.doc.canvas.aspect, data: JSON.stringify(made.data), texts: facts.texts, slots: facts.slots, durationMs: facts.durationMs } });
  return tView(t);
}

export async function renameTemplate(ownerId: string, id: string, body: unknown): Promise<TemplateView> {
  const b = RenameTemplateBody.safeParse(body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Check the request.", "BAD_REQUEST");
  await ownTemplate(ownerId, id);
  await db.editorTemplate.updateMany({ where: { id, ownerId }, data: { name: b.data.name } });
  return tView(await ownTemplate(ownerId, id));
}

export async function deleteTemplate(ownerId: string, id: string): Promise<void> {
  const r = await db.editorTemplate.deleteMany({ where: { id, ownerId } });
  if (r.count === 0) throw noTemplate();
}

/**
 * A new project from a template: its canvas, titles and colour clips, and (when a file is given) that video or photo
 * in the template's first slot with the slot's framing. 201-style `created` is false when the clientKey matched a
 * project made before.
 */
export async function useTemplate(ownerId: string, actor: Actor, id: string, body: unknown): Promise<{ project: ProjectView; created: boolean }> {
  const b = UseTemplateBody.safeParse(body ?? {});
  if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Check the request.", "BAD_REQUEST");
  const t = await ownTemplate(ownerId, id);
  const data = parseTemplate(t.data);
  if (!data.ok) throw new HttpError(400, "This template can't be read any more. Delete it and save it again from a project.", "BAD_TEMPLATE");
  let file: SourceFile | null = null;
  if (b.data.mediaId) {
    const m = await ownedMedia(ownerId, b.data.mediaId);
    // The same check a project started from a file gets, before any project is made: there to use, a video or a photo.
    const kind = placeable(m);
    file = { id: m.id, kind, duration: m.duration, width: m.width, height: m.height };
  }
  const doc = docFromTemplate(data.data, file);
  if (!doc.ok) throw new HttpError(400, doc.error, "BAD_TEMPLATE");
  const { aspect, fps } = data.data.doc.canvas;
  const made = await createProject(ownerId, actor, { name: b.data.name ?? t.name, ...(isAspect(aspect) ? { aspect } : {}), ...(isFps(fps) ? { fps: fps as Fps } : {}), ...(b.data.clientKey ? { clientKey: b.data.clientKey } : {}) });
  if (!made.created) return made;
  try {
    // The saved timeline is checked again on the way in (lib/editor/projects.ts): the file must be this studio's and fit its clip.
    const project = await updateProject(ownerId, made.project.id, { doc: doc.doc, revision: made.project.revision }, actor);
    return { project, created: true };
  } catch (e) {
    // Never seen by anyone: taken out whole, so the same clientKey can be tried again.
    await db.editorProject.deleteMany({ where: { id: made.project.id, ownerId } }).catch(() => {});
    throw e;
  }
}
