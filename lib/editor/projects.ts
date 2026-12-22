import "server-only";
import { z } from "zod";
import type { EditorProject, EditorProjectVersion } from "@prisma/client";
import { db } from "../db";
import { HttpError } from "../http";
import { mediaView, ownedMedia } from "../services";
import { reachableMedia } from "../media/reach";
import { previewUrl } from "../media/preview";
import { ASPECTS, FPS, NAME_MAX, US, an, clipCount, coverMediaId, docDurationUs, docFromMedia, docJson, docMediaIds, newDoc, parseDoc, type Aspect, type Fps, type ProjectDoc } from "./doc-core";

/**
 * R1562: Editor projects, Phase 1 round 1 (docs/studio-plan.md). Make one (empty, or from a file in the library,
 * which is referenced and never copied), list, open, rename, change the timeline with a revision check, duplicate,
 * archive and delete. Every call is scoped to the studio owner; a project id from another studio is a 404.
 *
 * Saving the timeline names the revision it started from. When someone else saved first it is refused (409
 * STALE_REVISION) with the revision that is there now, so a second tab reloads instead of overwriting. While someone
 * edits, the state before their change is kept as a version at most every SNAPSHOT_EVERY_MS, newest
 * EDITOR_VERSIONS_MAX kept, and any of them can be restored.
 */

export const PROJECTS_MAX = 500;
export const PAGE = 24;
export const SNAPSHOT_EVERY_MS = 5 * 60_000;
export const EDITOR_VERSIONS_MAX = 30;
export const SORTS = ["edited", "created", "name"] as const;
export type Sort = (typeof SORTS)[number];
export const isSort = (v: unknown): v is Sort => typeof v === "string" && (SORTS as readonly string[]).includes(v);
export const Q_MAX = 80;
const UNTITLED = "Untitled project";

type Actor = { id: string };

export type ProjectView = {
  id: string;
  name: string;
  aspect: Aspect;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  clips: number;
  revision: number;
  coverUrl: string | null;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  editedAt: string;
};

/** A file the project uses, as the editor draws it. */
export type EditorFile = { id: string; name: string; kind: "video" | "image" | "audio"; duration: number | null; width: number | null; height: number | null; url: string | null; thumbnailUrl: string | null };
export type ProjectDetail = ProjectView & { doc: ProjectDoc; files: EditorFile[]; missing: string[] };
export type VersionView = { revision: number; reason: string; durationMs: number; clips: number; createdAt: string };

const asAspect = (v: string): Aspect => ((ASPECTS as readonly string[]).includes(v) ? (v as Aspect) : "9:16");
const isUnique = (e: unknown) => (e as { code?: string })?.code === "P2002";
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};
const notFound = () => new HttpError(404, "We couldn't find that project.", "NOT_FOUND");

/** A file name as a project name: no extension, no runs of spaces, at most NAME_MAX. */
export function nameFromFile(filename: string | null | undefined): string {
  const base = (filename ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[\s_]+/g, " ").trim();
  return base.slice(0, NAME_MAX).trim() || UNTITLED;
}

/** "<name> copy", shortened so it still fits. */
export function copyName(name: string): string {
  const tail = " copy";
  return `${name.slice(0, NAME_MAX - tail.length).trimEnd()}${tail}`;
}

function summary(doc: ProjectDoc) {
  return {
    aspect: doc.canvas.aspect,
    width: doc.canvas.width,
    height: doc.canvas.height,
    fps: doc.canvas.fps,
    durationMs: Math.round(docDurationUs(doc) / (US / 1000)),
    clipCount: clipCount(doc),
    coverMediaId: coverMediaId(doc),
  };
}

async function covers(ownerId: string, rows: Pick<EditorProject, "coverMediaId">[]): Promise<Map<string, string | null>> {
  const ids = [...new Set(rows.map((r) => r.coverMediaId).filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const files = await db.media.findMany({ where: { id: { in: ids }, userId: ownerId, deletedAt: null }, select: { id: true, storageKey: true, thumbnailKey: true, mimeType: true, workspaceKey: true, uploadedById: true } });
  const reach = await reachableMedia(ownerId, files);
  return new Map(await Promise.all(reach.map(async (m) => [m.id, await previewUrl(m, "thumb")] as const)));
}

function view(p: EditorProject, cover: string | null): ProjectView {
  return {
    id: p.id,
    name: p.name,
    aspect: asAspect(p.aspect),
    width: p.width,
    height: p.height,
    fps: p.fps,
    durationMs: p.durationMs,
    clips: p.clipCount,
    revision: p.revision,
    coverUrl: cover,
    archived: !!p.archivedAt,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    editedAt: p.editedAt.toISOString(),
  };
}

async function viewOne(ownerId: string, p: EditorProject) {
  const c = await covers(ownerId, [p]);
  return view(p, (p.coverMediaId && c.get(p.coverMediaId)) || null);
}

async function live(ownerId: string, id: string) {
  const p = await db.editorProject.findFirst({ where: { id, ownerId, deletedAt: null } });
  if (!p) throw notFound();
  return p;
}

/* ------------------------------------------------------------------ list */

export async function listProjects(ownerId: string, o: { q?: string | null; sort?: Sort; archived?: boolean; cursor?: string | null; limit?: number } = {}): Promise<{ projects: ProjectView[]; nextCursor: string | null; total: number }> {
  const limit = Math.min(100, Math.max(1, o.limit ?? PAGE));
  const skip = o.cursor && /^\d{1,5}$/.test(o.cursor) ? Number(o.cursor) : 0;
  const q = o.q?.trim().slice(0, Q_MAX);
  const where = { ownerId, deletedAt: null, archivedAt: o.archived ? { not: null } : null, ...(q ? { name: { contains: q, ...ci } } : {}) };
  const orderBy = o.sort === "name" ? [{ name: "asc" as const }, { id: "asc" as const }] : o.sort === "created" ? [{ createdAt: "desc" as const }, { id: "desc" as const }] : [{ editedAt: "desc" as const }, { id: "desc" as const }];
  const [rows, total] = await Promise.all([db.editorProject.findMany({ where, orderBy, skip, take: limit + 1 }), db.editorProject.count({ where })]);
  const page = rows.slice(0, limit);
  const c = await covers(ownerId, page);
  return { projects: page.map((p) => view(p, (p.coverMediaId && c.get(p.coverMediaId)) || null)), nextCursor: rows.length > limit ? String(skip + limit) : null, total };
}

/* ------------------------------------------------------------------ create */

export const CreateBody = z
  .object({
    name: z.string().trim().min(1, "Give the project a name.").max(NAME_MAX, `A name is at most ${NAME_MAX} characters.`).optional(),
    aspect: z.enum(ASPECTS).optional(),
    fps: z.custom<Fps>((v) => typeof v === "number" && (FPS as readonly number[]).includes(v), "Pick 24, 25, 30, 50 or 60 frames a second.").optional(),
    /** Start from this file in the library (a video or a photo). */
    mediaId: z.string().min(1).max(64).optional(),
    /** Idempotent create: the same key returns the same project. */
    clientKey: z.string().min(1).max(64).optional(),
  })
  .strict();
export type CreateInput = z.infer<typeof CreateBody>;

type Stored = { mimeType: string; status: string; deletedAt: Date | null; originalGoneAt: Date | null };

/** What a stored file is to the editor, once it is there to use: finished uploading, not in the Trash, original kept. */
function fileKind(m: Stored): "video" | "image" | "audio" | null {
  if (m.deletedAt) throw new HttpError(400, "That file is in the Trash. Restore it first.", "TRASHED");
  if (m.originalGoneAt) throw new HttpError(400, "That file's original was removed after it was posted, so it can't be edited.", "ORIGINAL_GONE");
  if (m.status === "uploading" || m.status === "failed") throw new HttpError(400, "That file hasn't finished uploading.", "NOT_READY");
  for (const k of ["video", "image", "audio"] as const) if (m.mimeType.startsWith(`${k}/`)) return k;
  return null;
}

/** A file a project can start from: a video or a photo. */
export function placeable(m: Stored): "video" | "image" {
  const k = fileKind(m);
  if (k === "video" || k === "image") return k;
  throw new HttpError(400, "Pick a video or a photo.", "BAD_FILE");
}

export async function createProject(ownerId: string, actor: Actor, input: CreateInput): Promise<{ project: ProjectView; created: boolean }> {
  const clientKey = input.clientKey?.trim() || null;
  if (clientKey) {
    const same = await db.editorProject.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } } });
    if (same?.deletedAt) throw new HttpError(409, "That project was deleted.", "DELETED");
    if (same) return { project: await viewOne(ownerId, same), created: false };
  }
  const count = await db.editorProject.count({ where: { ownerId, deletedAt: null } });
  if (count >= PROJECTS_MAX) throw new HttpError(409, `You have ${PROJECTS_MAX} projects, the most one studio keeps. Delete one you no longer need first.`, "TOO_MANY");
  let doc: ProjectDoc;
  let name = input.name ?? UNTITLED;
  if (input.mediaId) {
    const m = await ownedMedia(ownerId, input.mediaId);
    const kind = placeable(m);
    doc = docFromMedia({ id: m.id, kind, duration: m.duration, width: m.width, height: m.height }, input.aspect, input.fps ?? 30);
    name = input.name ?? nameFromFile(m.originalFilename);
  } else {
    doc = newDoc(input.aspect ?? "9:16", input.fps ?? 30);
  }
  const body = docJson(doc);
  if (!body) throw new HttpError(413, "That project is too large to save.", "TOO_LARGE");
  const data = { ownerId, createdById: actor.id, clientKey, name, doc: body, ...summary(doc) };
  try {
    const p = await db.editorProject.create({ data });
    await proxiesFor(ownerId, docMediaIds(doc));
    return { project: await viewOne(ownerId, p), created: true };
  } catch (e) {
    if (!isUnique(e) || !clientKey) throw e;
    const same = await db.editorProject.findUnique({ where: { ownerId_clientKey: { ownerId, clientKey } } });
    if (!same) throw e;
    return { project: await viewOne(ownerId, same), created: false };
  }
}

/* ------------------------------------------------------------------ open */

export async function getProject(ownerId: string, id: string): Promise<ProjectDetail> {
  const p = await live(ownerId, id);
  const parsed = parseDoc(p.doc);
  // A stored doc always passed this check when it was saved; one that no longer reads opens empty rather than crashing.
  const doc = parsed.ok ? parsed.doc : newDoc(asAspect(p.aspect));
  const ids = docMediaIds(doc);
  const rows = ids.length ? await db.media.findMany({ where: { id: { in: ids }, userId: ownerId, deletedAt: null } }) : [];
  const reach = await reachableMedia(ownerId, rows);
  const files = await Promise.all(
    reach.map(async (m): Promise<EditorFile> => {
      const v = await mediaView(m);
      return { id: m.id, name: m.originalFilename, kind: m.mimeType.startsWith("image/") ? "image" : m.mimeType.startsWith("audio/") ? "audio" : "video", duration: m.duration, width: m.width, height: m.height, url: v.url, thumbnailUrl: v.thumbnailUrl };
    }),
  );
  const have = new Set(files.map((f) => f.id));
  const base = await viewOne(ownerId, p);
  return { ...base, doc, files: ids.flatMap((i) => files.filter((f) => f.id === i)), missing: ids.filter((i) => !have.has(i)) };
}

/* ------------------------------------------------------------------ change */

export const ProjectPatch = z
  .object({
    name: z.string().trim().min(1, "Give the project a name.").max(NAME_MAX, `A name is at most ${NAME_MAX} characters.`),
    archived: z.boolean(),
    doc: z.unknown(),
    /** The revision this timeline change starts from. */
    revision: z.number().int().min(1),
  })
  .partial()
  .strict()
  .refine((b) => b.doc === undefined || b.revision !== undefined, { message: "Say which revision this change starts from.", path: ["revision"] })
  .refine((b) => b.name !== undefined || b.archived !== undefined || b.doc !== undefined, { message: "Nothing to change." });
export type PatchInput = z.infer<typeof ProjectPatch>;

/** "mediaId kind" for every file clip, so a file already used as a video is checked again when a save puts it in another kind of clip. */
const fileUses = (doc: ProjectDoc) => new Set(doc.tracks.flatMap((t) => t.clips.filter((c) => c.mediaId).map((c) => `${c.mediaId} ${c.kind}`)));

/** Each file a timeline adds (or uses in a new kind of clip) must be in this studio's library, reachable by whoever saves, and fit that clip. */
async function checkFiles(ownerId: string, doc: ProjectDoc, already: ReadonlySet<string>) {
  const added = new Map<string, Set<string>>();
  for (const t of doc.tracks)
    for (const c of t.clips) if (c.mediaId && !already.has(`${c.mediaId} ${c.kind}`)) added.set(c.mediaId, (added.get(c.mediaId) ?? new Set()).add(c.kind));
  if (!added.size) return;
  const rows = await db.media.findMany({ where: { id: { in: [...added.keys()] }, userId: ownerId }, select: { id: true, mimeType: true, status: true, deletedAt: true, originalGoneAt: true, workspaceKey: true, uploadedById: true } });
  const reach = new Map((await reachableMedia(ownerId, rows)).map((m) => [m.id, m]));
  for (const [id, kinds] of added) {
    const m = reach.get(id);
    if (!m) throw new HttpError(400, "One of those files isn't in your library.", "BAD_FILE");
    const is = fileKind(m);
    for (const k of kinds) {
      const fits = k === "audio" ? is === "video" || is === "audio" : k === is;
      if (!fits) throw new HttpError(400, `${an(k, true)} clip can't hold that file.`, "BAD_FILE");
    }
  }
}

async function snapshot(p: EditorProject, actor: Actor, reason: "auto" | "restore") {
  const parsed = parseDoc(p.doc);
  const s = parsed.ok ? summary(parsed.doc) : { durationMs: p.durationMs, clipCount: p.clipCount };
  await db.editorProjectVersion.create({ data: { projectId: p.id, revision: p.revision, doc: p.doc, reason, durationMs: s.durationMs, clipCount: s.clipCount, createdById: actor.id } }).catch((e) => {
    if (!isUnique(e)) throw e; // that revision is already kept
  });
  const old = await db.editorProjectVersion.findMany({ where: { projectId: p.id }, orderBy: [{ revision: "desc" }], skip: EDITOR_VERSIONS_MAX, select: { id: true } });
  if (old.length) await db.editorProjectVersion.deleteMany({ where: { id: { in: old.map((v) => v.id) } } });
}

async function snapshotDue(projectId: string, now: number) {
  const last = await db.editorProjectVersion.findFirst({ where: { projectId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  return !last || now - last.createdAt.getTime() >= SNAPSHOT_EVERY_MS;
}

const stale = (revision: number) => new HttpError(409, "This project changed in another tab or on another device. Reload it to see the latest version.", "STALE_REVISION", { revision });

/** Writes a new timeline if `from` is still the revision stored; the old one is kept as a version when one is due. */
async function writeDoc(ownerId: string, p: EditorProject, doc: ProjectDoc, from: number, actor: Actor, reason: "auto" | "restore") {
  if (p.revision !== from) throw stale(p.revision);
  const body = docJson(doc);
  if (!body) throw new HttpError(413, "That project is too large to save.", "TOO_LARGE");
  const prev = parseDoc(p.doc);
  await checkFiles(ownerId, doc, prev.ok ? fileUses(prev.doc) : new Set());
  const now = new Date();
  const due = reason === "restore" || (await snapshotDue(p.id, now.getTime()));
  const r = await db.editorProject.updateMany({ where: { id: p.id, ownerId, deletedAt: null, revision: from }, data: { doc: body, revision: { increment: 1 }, editedAt: now, ...summary(doc) } });
  if (r.count === 0) {
    const cur = await db.editorProject.findFirst({ where: { id: p.id, ownerId, deletedAt: null }, select: { revision: true } });
    throw cur ? stale(cur.revision) : notFound();
  }
  if (due) await snapshot(p, actor, reason);
  if (prev.ok) await proxiesFor(ownerId, docMediaIds(doc).filter((i) => !docMediaIds(prev.doc).includes(i)));
  else await proxiesFor(ownerId, docMediaIds(doc));
}

/** R1564: the Editor's working copies (preview proxy, frame strip, waveform) for files a project starts using. Never fails a save. */
async function proxiesFor(ownerId: string, ids: string[]) {
  if (ids.length) await import("./media").then((m) => m.queueProxies(ownerId, ids)).catch((e) => console.error("[editor] proxies", String((e as Error)?.message ?? e).slice(0, 300)));
}

export async function updateProject(ownerId: string, id: string, b: PatchInput, actor: Actor): Promise<ProjectView> {
  const p = await live(ownerId, id);
  if (b.doc !== undefined) {
    const parsed = parseDoc(b.doc);
    if (!parsed.ok) throw new HttpError(400, parsed.error, "BAD_DOC");
    await writeDoc(ownerId, p, parsed.doc, b.revision!, actor, "auto");
  }
  const data: { name?: string; archivedAt?: Date | null } = {};
  if (b.name !== undefined) data.name = b.name;
  if (b.archived !== undefined) data.archivedAt = b.archived ? (p.archivedAt ?? new Date()) : null;
  if (Object.keys(data).length) await db.editorProject.updateMany({ where: { id, ownerId, deletedAt: null }, data });
  return viewOne(ownerId, await live(ownerId, id));
}

export async function duplicateProject(ownerId: string, id: string, actor: Actor): Promise<ProjectView> {
  const p = await live(ownerId, id);
  const count = await db.editorProject.count({ where: { ownerId, deletedAt: null } });
  if (count >= PROJECTS_MAX) throw new HttpError(409, `You have ${PROJECTS_MAX} projects, the most one studio keeps. Delete one you no longer need first.`, "TOO_MANY");
  const c = await db.editorProject.create({
    data: { ownerId, createdById: actor.id, name: copyName(p.name), doc: p.doc, aspect: p.aspect, width: p.width, height: p.height, fps: p.fps, durationMs: p.durationMs, clipCount: p.clipCount, coverMediaId: p.coverMediaId },
  });
  // Usually the source project already has them; a file whose copies were cleared gets them again.
  const parsed = parseDoc(p.doc);
  if (parsed.ok) await proxiesFor(ownerId, docMediaIds(parsed.doc));
  return viewOne(ownerId, c);
}

/** Out of the Editor. The files it used stay in the library, untouched. */
export async function deleteProject(ownerId: string, id: string): Promise<void> {
  const r = await db.editorProject.updateMany({ where: { id, ownerId, deletedAt: null }, data: { deletedAt: new Date() } });
  if (r.count === 0) throw notFound();
}

/* ------------------------------------------------------------------ versions */

const versionView = (v: Pick<EditorProjectVersion, "revision" | "reason" | "durationMs" | "clipCount" | "createdAt">): VersionView => ({ revision: v.revision, reason: v.reason, durationMs: v.durationMs, clips: v.clipCount, createdAt: v.createdAt.toISOString() });

export async function listVersions(ownerId: string, id: string): Promise<VersionView[]> {
  await live(ownerId, id);
  const rows = await db.editorProjectVersion.findMany({ where: { projectId: id }, orderBy: { revision: "desc" }, take: EDITOR_VERSIONS_MAX, select: { revision: true, reason: true, durationMs: true, clipCount: true, createdAt: true } });
  return rows.map(versionView);
}

export const RestoreBody = z.object({ revision: z.number().int().min(1), from: z.number().int().min(1) }).strict();

/** Puts a kept version back as the newest revision; what was there is kept as a version first, so a restore is undoable. */
export async function restoreVersion(ownerId: string, id: string, b: z.infer<typeof RestoreBody>, actor: Actor): Promise<ProjectView> {
  const p = await live(ownerId, id);
  const v = await db.editorProjectVersion.findUnique({ where: { projectId_revision: { projectId: id, revision: b.revision } } });
  if (!v) throw new HttpError(404, "That version is no longer kept.", "NOT_FOUND");
  const parsed = parseDoc(v.doc);
  if (!parsed.ok) throw new HttpError(400, "That version can't be read.", "BAD_DOC");
  await writeDoc(ownerId, p, parsed.doc, b.from, actor, "restore");
  return viewOne(ownerId, await live(ownerId, id));
}
