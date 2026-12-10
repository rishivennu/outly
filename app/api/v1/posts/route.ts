import type { Prisma } from "@prisma/client";
import { apiError, apiJson, apiRoute } from "@/lib/api-v1";
import { apiPost, apiQueue, type QueueAnswer } from "@/lib/api-v1-core";
import { postCreateBody, postListQuery } from "@/lib/api-v1-schemas";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { realUserId } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { postFilter } from "@/lib/profiles";
import { readApiBody } from "@/lib/api-v1-body";
import { savePost, schedulePost } from "@/lib/posts/compose";
import { memberBlock } from "@/lib/team/roles";
import { assertMediaReady } from "@/lib/media/upload-server";

export const dynamic = "force-dynamic";

/** The post's time for from/to: when it is booked for, else when it went out, else when it was made. */
function timeRange(from?: Date, to?: Date): Prisma.PostWhereInput {
  if (!from && !to) return {};
  const r = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  return { OR: [{ scheduledAt: r }, { scheduledAt: null, publishedAt: r }, { scheduledAt: null, publishedAt: null, createdAt: r }] };
}

/** Posts, newest first. `cursor` is the `nextCursor` of the page before. */
export const GET = apiRoute(
  async (req, { user }) => {
    const p = postListQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
    const base: Prisma.PostWhereInput = { userId: user.id, archivedAt: null, ...(await postFilter(user)).where };
    const and: Prisma.PostWhereInput[] = [timeRange(p.from ? new Date(p.from) : undefined, p.to ? new Date(p.to) : undefined)];
    if (p.status) and.push({ status: p.status });
    if (p.cursor) {
      // Keyset paging from a post this key can see, so a cursor can't be used to probe someone else's posts.
      const c = await db.post.findFirst({ where: { ...base, id: p.cursor }, select: { id: true, createdAt: true } });
      if (!c) return apiError(400, "bad_cursor", "That cursor isn't valid. Start again without it.");
      and.push({ OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }] });
    }
    const rows = await db.post.findMany({
      where: { ...base, AND: and },
      include: { targets: true, items: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: p.limit + 1,
    });
    const page = rows.slice(0, p.limit);
    return apiJson({ data: page.map(apiPost), nextCursor: rows.length > p.limit ? page[page.length - 1]!.id : null });
  },
  { name: "posts.list", as: () => ({ method: "GET", path: "/api/posts" }) },
);

/**
 * Makes a draft, a scheduled post when scheduledAt is set, or (R1431) a post booked into the next open queue slot
 * with "schedule": "queue", picked on the server (lib/slots-server.ts bookNextSlot). It is the composer's own save and schedule
 * (lib/posts/compose.ts), so plan limits, the X allowance, caption limits and team roles apply exactly as in the app.
 */
export const POST = apiRoute(
  async (req, { user }) => {
    // The body is read once (capped at 256 KB): its hash goes with an Idempotency-Key, so the same key with another body is refused.
    const raw = await readApiBody(req);
    return idempotent(req, realUserId(user), "v1:posts", async () => {
      const body = postCreateBody.parse(JSON.parse(raw));
      // R1433: a file sent over the API is posted once it has finished processing, never half way.
      await assertMediaReady(user, [body.mediaId, ...(body.items ?? []).map((i) => i.mediaId)]);
      if (body.scheduledAt || body.schedule) {
        const blocked = memberBlock(user.role, "POST", "/api/posts/new/launch");
        if (blocked) throw new HttpError(403, blocked, "ROLE");
      }
      // With an Idempotency-Key, a retry after a refused schedule saves into the same draft instead of making another.
      const idem = req.headers.get("idempotency-key")?.trim();
      const clientKey = idem ? `api-${sha256(`${user.id}:${idem}`).slice(0, 40)}` : undefined;
      const { scheduledAt, schedule, ...draft } = body;
      const saved = await savePost(user, { ...draft, clientKey });
      const id = saved.post.id;
      let queue: QueueAnswer | undefined;
      if (scheduledAt || schedule) {
        try {
          const r = await schedulePost(user, id, schedule ? { mode: "schedule", queue: true, confirmed: true } : { mode: "schedule", scheduledAt: new Date(scheduledAt!).toISOString(), confirmed: true }, "realistic");
          queue = r.queue;
        } catch (e) {
          // The draft is kept: say which one, so the caller can fix the time or remove it.
          if (e instanceof HttpError) throw new HttpError(e.status, e.message, e.code, { ...e.extra, draftId: id });
          throw e;
        }
      }
      const full = await db.post.findUniqueOrThrow({ where: { id }, include: { targets: true, items: true } });
      return apiJson({ data: apiPost(full), ...(queue ? { queue: apiQueue(queue) } : {}) }, 201);
    }, { fingerprint: sha256(raw) });
  },
  { name: "posts.create", limit: [30, 60_000], as: () => ({ method: "POST", path: "/api/posts" }) },
);
