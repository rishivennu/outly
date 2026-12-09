import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { apiError, apiJson, apiRoute } from "@/lib/api-v1";
import { apiPost, POST_STATUSES } from "@/lib/api-v1-core";
import { db } from "@/lib/db";
import { HttpError } from "@/lib/http";
import { sha256 } from "@/lib/crypto";
import { realUserId } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { postFilter } from "@/lib/profiles";
import { readApiBody } from "@/lib/api-v1-body";
import { savePost, schedulePost } from "@/lib/posts/compose";
import { memberBlock } from "@/lib/team/roles";
import { platformSchema } from "@/lib/validation";
import { MAX_SLIDES, POST_FORMATS } from "@/lib/formats";

export const dynamic = "force-dynamic";

const cuid = z.string().regex(/^[A-Za-z0-9]{1,40}$/, "Bad id.");
const when = z.string().datetime({ offset: true });

const listQuery = z.object({
  status: z.enum(POST_STATUSES as [string, ...string[]]).optional(),
  from: when.optional(),
  to: when.optional(),
  cursor: cuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/** The post's time for from/to: when it is booked for, else when it went out, else when it was made. */
function timeRange(from?: Date, to?: Date): Prisma.PostWhereInput {
  if (!from && !to) return {};
  const r = { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) };
  return { OR: [{ scheduledAt: r }, { scheduledAt: null, publishedAt: r }, { scheduledAt: null, publishedAt: null, createdAt: r }] };
}

/** Posts, newest first. `cursor` is the `nextCursor` of the page before. */
export const GET = apiRoute(
  async (req, { user }) => {
    const p = listQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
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

const text = (max: number) => z.string().max(max).optional().nullable();

const createBody = z
  .object({
    mediaId: cuid,
    title: text(200),
    format: z.enum(POST_FORMATS).optional(),
    items: z.array(z.object({ mediaId: cuid, altText: text(1000) }).strict()).max(MAX_SLIDES).optional(),
    targets: z
      .array(
        z
          .object({
            platform: platformSchema,
            accountId: cuid.optional(),
            title: text(200),
            caption: text(5000),
            description: text(5000),
            hashtags: text(1000),
            firstComment: text(10000),
          })
          .strict(),
      )
      .min(1, "Add at least one target.")
      .refine((ts) => new Set(ts.map((t) => t.platform)).size === ts.length, "One target per platform."),
    scheduledAt: when.optional(),
  })
  .strict();

/**
 * Makes a draft, or a scheduled post when scheduledAt is set. It is the composer's own save and schedule
 * (lib/posts/compose.ts), so plan limits, the X allowance, caption limits and team roles apply exactly as in the app.
 */
export const POST = apiRoute(
  async (req, { user }) => {
    // The body is read once: its hash goes with an Idempotency-Key, so the same key with another body is refused.
    const raw = await readApiBody(req);
    return idempotent(req, realUserId(user), "v1:posts", async () => {
      const body = createBody.parse(JSON.parse(raw));
      if (body.scheduledAt) {
        const blocked = memberBlock(user.role, "POST", "/api/posts/new/launch");
        if (blocked) throw new HttpError(403, blocked, "ROLE");
      }
      // With an Idempotency-Key, a retry after a refused schedule saves into the same draft instead of making another.
      const idem = req.headers.get("idempotency-key")?.trim();
      const clientKey = idem ? `api-${sha256(`${user.id}:${idem}`).slice(0, 40)}` : undefined;
      const { scheduledAt, ...draft } = body;
      const saved = await savePost(user, { ...draft, clientKey });
      const id = saved.post.id;
      if (scheduledAt) {
        try {
          await schedulePost(user, id, { mode: "schedule", scheduledAt: new Date(scheduledAt).toISOString(), confirmed: true }, "realistic");
        } catch (e) {
          // The draft is kept: say which one, so the caller can fix the time or remove it.
          if (e instanceof HttpError) throw new HttpError(e.status, e.message, e.code, { ...e.extra, draftId: id });
          throw e;
        }
      }
      const full = await db.post.findUniqueOrThrow({ where: { id }, include: { targets: true, items: true } });
      return apiJson({ data: apiPost(full) }, 201);
    }, { fingerprint: sha256(raw) });
  },
  { name: "posts.create", limit: [30, 60_000], as: () => ({ method: "POST", path: "/api/posts" }) },
);
