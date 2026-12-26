import { z } from "zod";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { bookBatch } from "@/lib/posts/bulk-server";
import { withScheduleLock } from "@/lib/schedule/calendar-server";
import { bulkScheduleSchema } from "@/lib/validation";
import { ownedJob } from "./jobs";
import { attachClipToPost } from "./publish";
import { parseSettings } from "./settings-core";
import { SERIES_BOOK_MAX, SERIES_HELD, bookedOrderProblem, orderProblem, partProblem, seriesItems, seriesOrder, seriesTitle, seriesTotal, type SeriesClip } from "./series-core";

/**
 * R1590: a Clipper series (or any picked clips) booked onto the calendar in one go. The same booking as a batch from
 * the bulk planner (lib/posts/bulk-server bookBatch: role, accounts, plan, platform rules, the calendar checked again
 * inside the workspace lock, each post verified as scheduled with its publishing job waiting), plus:
 * - the parts go out in watching order: Part 01 strictly first, checked here whatever the screen sent;
 * - "Part 3 of 10" goes in front of a part's own words only when asked, never over them;
 * - each booked post is linked back to its clip, so the Clipper shows it as posted and never books it twice.
 * The check that no part has a post yet, the booking and the links all happen under one workspace lock, so two tabs
 * pressing Schedule at once can't book the same part twice. A post an earlier booking made for a part but never
 * linked (an answer lost half way, a link that failed) is found by its file and series batch and linked first, so a
 * retry refuses instead of booking that part again.
 */

const seriesBatchId = (jobId: string) => `clip${jobId}`.slice(0, 40);

export const seriesBookSchema = z.object({
  clipIds: z.array(z.string().min(1).max(40)).min(1).max(SERIES_BOOK_MAX),
  /** One time per clip, in the same order as clipIds. */
  times: z.array(z.string().datetime()).min(1).max(SERIES_BOOK_MAX),
  platforms: z.array(z.string()).min(1).max(12),
  accountIds: z.array(z.string()).max(10).optional(),
  seriesTag: z.boolean().optional(),
  schedule: z.unknown().optional(),
});
export type SeriesBookInput = z.infer<typeof seriesBookSchema>;

type Actor = { id: string; role?: string | null; timezone?: string | null };

export async function bookSeries(ownerId: string, jobId: string, input: SeriesBookInput, actor: Actor) {
  if (actor.role === "editor") throw new HttpError(403, "Editors can't publish. Send a review link, or ask the owner or a manager to launch it.", "ROLE");
  const ids = [...new Set(input.clipIds)];
  if (ids.length !== input.clipIds.length) throw new HttpError(400, "The same part is in the list twice.", "DUPLICATE");
  if (input.times.length !== ids.length) throw new HttpError(400, "Each part needs one time.", "BAD_TIMES");
  const job = await ownedJob(ownerId, jobId);
  const mode = parseSettings(job.settings).mode;
  const timeOf = new Map(ids.map((id, i) => [id, input.times[i]!]));

  return withScheduleLock(ownerId, async () => {
    // Read inside the lock: a part another tab just booked has its post by now.
    const rows = await db.generatedClip.findMany({
      where: { id: { in: ids }, ownerId, jobId: job.id, deletedAt: null },
      select: { id: true, seq: true, start: true, title: true, caption: true, hashtags: true, mediaId: true, renderStatus: true, postId: true, status: true },
    });
    if (rows.length !== ids.length) throw new HttpError(404, "One of those parts is gone. Reload the Clipper and pick again.", "NO_CLIP");
    const all = await db.generatedClip.findMany({ where: { ownerId, jobId: job.id, deletedAt: null, seq: { not: null } }, select: { id: true, seq: true, title: true, postId: true } });
    const total = seriesTotal(all);

    // A part whose post was deleted is free again (R1590 review #4), the way Create unlinks it.
    const linkedTo = rows.map((r) => r.postId).filter((id): id is string => !!id);
    if (linkedTo.length) {
      const alive = new Set((await db.post.findMany({ where: { id: { in: linkedTo }, userId: ownerId }, select: { id: true } })).map((p) => p.id));
      for (const r of rows) {
        if (!r.postId || alive.has(r.postId)) continue;
        await db.generatedClip.updateMany({ where: { id: r.id, ownerId, postId: r.postId }, data: { postId: null, ...(r.status === "published" ? { status: "approved" } : {}) } });
        r.postId = null;
        if (r.status === "published") r.status = "approved";
      }
    }
    // A post an earlier booking of this series made for a part but never linked: linked now, so the part is refused below.
    const files = rows.filter((r) => !r.postId && r.mediaId).map((r) => r.mediaId!);
    if (files.length) {
      const orphans = await db.post.findMany({ where: { userId: ownerId, batchId: seriesBatchId(job.id), mediaId: { in: files } }, select: { id: true, mediaId: true }, orderBy: { createdAt: "asc" } });
      for (const p of orphans) {
        const r = rows.find((x) => !x.postId && x.mediaId === p.mediaId);
        if (!r) continue;
        const a = await attachClipToPost(ownerId, r.id, p.id).catch(() => ({ ok: false }));
        if (a.ok) r.postId = p.id;
      }
    }
    const clips: SeriesClip[] = rows.map((r) => ({ ...r, post: r.postId ? { id: r.postId, status: "", scheduledAt: null } : null }));
    for (const c of rows) if (c.status === "discarded") throw new HttpError(409, `${seriesTitle(c, total)} was rejected.`, "DISCARDED");
    for (const c of clips) {
      const why = partProblem({ ...c, title: seriesTitle(c, total) });
      if (why) throw new HttpError(409, why, "PART_NOT_READY");
    }
    // Watching order for a split or hand-set series; picked AI clips keep the order they were sent in.
    const ordered = mode === "ai" ? ids.map((id) => clips.find((c) => c.id === id)!) : seriesOrder(clips);
    const times = ordered.map((c) => timeOf.get(c.id)!);
    if (mode !== "ai") {
      const why = orderProblem(
        ordered.map((c) => ({ seq: c.seq, title: seriesTitle(c, total) })),
        times,
      );
      if (why) throw new HttpError(400, why, "SERIES_ORDER");
      // And with the parts of this series already on the calendar, whichever booking placed them (R1590 review #1).
      const others = all.filter((c) => c.postId && !timeOf.has(c.id));
      const held = others.length
        ? await db.post.findMany({ where: { id: { in: others.map((c) => c.postId!) }, userId: ownerId, status: { in: [...SERIES_HELD] } }, select: { id: true, scheduledAt: true, publishedAt: true } })
        : [];
      const heldAt = new Map(held.map((p) => [p.id, (p.scheduledAt ?? p.publishedAt)?.toISOString() ?? null]));
      const clash = bookedOrderProblem(
        ordered.map((c, i) => ({ seq: c.seq, title: seriesTitle(c, total), at: times[i]! })),
        others.filter((c) => heldAt.has(c.postId!)).map((c) => ({ seq: c.seq, title: seriesTitle({ seq: c.seq, title: c.title }, total), at: heldAt.get(c.postId!) ?? null })),
      );
      if (clash) throw new HttpError(400, clash, "SERIES_ORDER");
    }
    const media = await db.media.findFirst({ where: { id: job.mediaId ?? "" }, select: { originalFilename: true } }).catch(() => null);
    const name = (media?.originalFilename ?? "video").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 40);
    const body = bulkScheduleSchema.parse({
      format: "video",
      platforms: input.platforms,
      ...(input.accountIds?.length ? { accountIds: input.accountIds } : {}),
      items: seriesItems(ordered, times, { tag: !!input.seriesTag && mode !== "ai", total }),
      // Every booking of one series shares its batch, so the Calendar and Content can show the series together.
      batch: { id: seriesBatchId(job.id), name: `${mode === "ai" ? "Clips" : "Series"} · ${name} · ${total || ordered.length} ${mode === "ai" ? "clips" : "parts"}`.slice(0, 80) },
      schedule: input.schedule ?? null,
    });
    const r = await bookBatch(ownerId, body, actor);

    // Each post goes back on its clip, a verified one first. A post that failed to launch stays a draft, linked too
    // (R1590 review #2): the part shows its draft, and a second booking can't make another post of the same part.
    const bad = new Set(r.failed.map((f) => f.postId));
    const byMedia = new Map(ordered.map((c) => [c.mediaId!, c.id]));
    const linked = new Set<string>();
    const tied = new Set<string>();
    for (const p of [...r.posts.filter((x) => !bad.has(x.id)), ...r.posts.filter((x) => bad.has(x.id))]) {
      const clipId = p.media?.id ? byMedia.get(p.media.id) : undefined;
      if (!clipId || tied.has(clipId)) continue;
      const a = await attachClipToPost(ownerId, clipId, p.id).catch(() => ({ ok: false }));
      if (!a.ok) continue;
      tied.add(clipId);
      if (!bad.has(p.id)) linked.add(clipId);
    }
    return { ...r, linked: linked.size, parts: ordered.map((c, i) => ({ clipId: c.id, seq: c.seq, at: times[i]!, linked: linked.has(c.id) })) };
  });
}
