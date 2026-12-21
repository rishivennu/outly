import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { fromApp, previewUrl } from "./preview";
import { mediaBytes } from "../storage/quota";
import { DOC_MIME, isPdfMime } from "../formats";
import { featureOn } from "../release3";
import { checkPerkOn, entitlements } from "../billing/entitlements";
import { hasPerk } from "../billing/plan-rules";
import { postAccountWhere, type Scope } from "../profiles-core";
import { listWorkspaces } from "../workspaces";
import { baseScopeOf, visibleWorkspaces } from "../workspaces-core";
import { fileVisible, libraryScope, MEDIA_PAGE, MEDIA_Q_MAX, USED_BY_MAX, type LibraryFile, type LibraryView, type MediaKind } from "./library-core";

/**
 * R1373: the server side of the media library (rules in ./library-core.ts). Every read is by the studio owner's id
 * (`user.id` is the owner even for a team member), so one studio never lists another's files.
 */
export type LibraryUser = { id: string; name: string; actor: { id: string; name: string } | null; scope: Scope; baseScope?: Scope; ws?: { key: string; name: string } | null };

// Case-insensitive search: Postgres needs `mode`, SQLite's LIKE already ignores ASCII case (and rejects `mode`).
const ci = (process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {};
/** Files worth listing: finished uploads that are not in Trash, and not the built-in sample video. */
const LISTED = { deletedAt: null, originalGoneAt: null, status: { notIn: ["failed", "uploading"] }, NOT: { storageKey: { startsWith: "sample/" } } };

/**
 * Who is looking and what their plan allows. A team member without "Shared media library" on the owner's plan gets
 * the upgrade popup (402); the owner always gets in, with `shared` saying whether the team extras are on.
 */
export async function libraryAccess(user: LibraryUser) {
  const e = await entitlements(user.id);
  if (user.actor) checkPerkOn(e, "shared-library");
  const base = baseScopeOf(user);
  const spaces = visibleWorkspaces(await listWorkspaces(user.id), base);
  const me = user.actor?.id ?? user.id;
  return {
    shared: hasPerk(e, "shared-library"),
    planName: e.planName,
    me,
    spaces,
    who: { active: user.ws?.key ?? null, visible: base === null ? null : spaces.map((w) => w.key), me },
  };
}

export async function mediaLibrary(user: LibraryUser, opts: { q?: string | null; kind?: MediaKind; mine?: boolean; cursor?: string | null } = {}): Promise<LibraryView> {
  const a = await libraryAccess(user);
  const q = opts.q?.trim().slice(0, MEDIA_Q_MAX);
  const and: Record<string, unknown>[] = [libraryScope(a.who)];
  if (q) and.push({ originalFilename: { contains: q, ...ci } });
  if (opts.kind === "image") and.push({ mimeType: { startsWith: "image/" } });
  if (opts.kind === "video") and.push({ NOT: { mimeType: { startsWith: "image/" } } }, { NOT: { mimeType: DOC_MIME } });
  if (opts.kind === "document") and.push({ mimeType: DOC_MIME });
  // R1445: PDFs are listed only while LinkedIn document posts are open, and never to the Outlly app (it can't use them).
  if ((await fromApp()) || !(await featureOn("linkedinPdf"))) and.push({ NOT: { mimeType: DOC_MIME } });
  // "Mine" is a team extra; without it everything listed is the owner's own anyway.
  if (opts.mine && a.shared) and.push({ uploadedById: a.me });
  const rows = await db.media.findMany({
    where: { userId: user.id, ...LISTED, AND: and },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MEDIA_PAGE + 1,
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    select: {
      id: true, originalFilename: true, mimeType: true, size: true, sizeBytes: true, duration: true, width: true, height: true, pages: true, createdAt: true,
      storageKey: true, thumbnailKey: true, uploadedById: true, workspaceKey: true,
      posts: { select: { id: true } },
      postItems: { select: { postId: true } },
    },
  });
  const page = rows.slice(0, MEDIA_PAGE);
  // R1558: name the posts holding each file, but only ones this person may see (a member limited to some accounts
  // never learns another account's post titles); the count above stays the true total.
  const usedIds = [...new Set(page.flatMap((m) => [...m.posts.map((p) => p.id), ...m.postItems.map((i) => i.postId)]))];
  const usedPosts = usedIds.length
    ? await db.post.findMany({ where: { id: { in: usedIds }, userId: user.id, ...postAccountWhere(null, user.scope) }, select: { id: true, title: true, hook: true, status: true, updatedAt: true }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] })
    : [];
  const usedOrder = new Map(usedPosts.map((p, i) => [p.id, i] as const));
  const usedView = new Map(usedPosts.map((p) => [p.id, { id: p.id, title: (p.title || p.hook || "Untitled").split("\n")[0]!.trim().slice(0, 90) || "Untitled", status: p.status }] as const));
  const names = new Map<string, string>();
  if (a.shared) {
    const ids = [...new Set(page.map((m) => m.uploadedById).filter((x): x is string => !!x))];
    if (ids.length) for (const u of await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })) names.set(u.id, u.name);
  }
  const known = new Set(a.spaces.map((w) => w.key));
  const files: LibraryFile[] = await Promise.all(
    page.map(async (m) => {
      const image = m.mimeType.startsWith("image/");
      // A photo is its own thumbnail (1131). A video without one shows an icon rather than loading the whole file.
      const thumb = await previewUrl(m, "thumb");
      return {
        id: m.id,
        name: m.originalFilename,
        kind: image ? ("image" as const) : isPdfMime(m.mimeType) ? ("document" as const) : ("video" as const),
        bytes: mediaBytes(m),
        duration: m.duration,
        width: m.width,
        height: m.height,
        pages: m.pages,
        createdAt: m.createdAt.toISOString(),
        thumbnailUrl: thumb,
        uploader: m.uploadedById ? (names.get(m.uploadedById) ?? null) : null,
        mine: m.uploadedById === a.me,
        // A key this person can't name (a workspace since removed, or one they are not in) reads as shared.
        workspace: m.workspaceKey && known.has(m.workspaceKey) ? m.workspaceKey : null,
        uses: new Set([...m.posts.map((p) => p.id), ...m.postItems.map((i) => i.postId)]).size,
        usedBy: [...new Set([...m.posts.map((p) => p.id), ...m.postItems.map((i) => i.postId)])]
          .filter((id) => usedView.has(id))
          .sort((x, y) => usedOrder.get(x)! - usedOrder.get(y)!)
          .slice(0, USED_BY_MAX)
          .map((id) => usedView.get(id)!),
      };
    }),
  );
  return {
    files,
    nextCursor: rows.length > MEDIA_PAGE ? page[page.length - 1]!.id : null,
    workspaces: a.spaces.map((w) => ({ key: w.key, name: w.name })),
    active: user.ws ? { key: user.ws.key, name: user.ws.name } : null,
    shared: a.shared,
    planName: a.planName,
  };
}

/**
 * File one of the studio's files under a workspace, or share it with all of them (null). A team extra: the plan
 * needs "Shared media library". The file has to be one this person's library lists, and the workspace one they can see.
 */
export async function fileUnder(user: LibraryUser, mediaId: string, workspaceKey: string | null) {
  const a = await libraryAccess(user);
  if (!a.shared) checkPerkOn(await entitlements(user.id), "shared-library");
  const m = await db.media.findFirst({ where: { id: mediaId, userId: user.id, ...LISTED }, select: { id: true, workspaceKey: true, uploadedById: true } });
  if (!m || !fileVisible(m, a.who)) throw new HttpError(404, "We couldn't find that file.", "NOT_FOUND");
  if (workspaceKey !== null && !a.spaces.some((w) => w.key === workspaceKey)) throw new HttpError(404, "That workspace isn't here any more. Refresh and pick another.", "NO_WORKSPACE");
  if (m.workspaceKey !== workspaceKey) await db.media.update({ where: { id: m.id }, data: { workspaceKey } });
  return { ok: true as const, id: m.id, workspace: workspaceKey };
}

/** A workspace was removed: its files stay in the library, shared with every workspace. */
export async function releaseWorkspaceFiles(ownerId: string, workspaceKey: string) {
  if (!workspaceKey) return 0;
  return (await db.media.updateMany({ where: { userId: ownerId, workspaceKey }, data: { workspaceKey: null } })).count;
}
