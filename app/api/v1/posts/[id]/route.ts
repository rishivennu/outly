import { apiJson, apiRoute } from "@/lib/api-v1";
import { apiPost, apiQueue } from "@/lib/api-v1-core";
import { postPatchBody } from "@/lib/api-v1-schemas";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { realUserId } from "@/lib/auth";
import { idempotent } from "@/lib/idempotency";
import { ownedPost } from "@/lib/services";
import { readApiBody } from "@/lib/api-v1-body";
import { schedulePost, setTargetOptions, unschedulePost } from "@/lib/posts/compose";

export const dynamic = "force-dynamic";

const load = (id: string) => db.post.findUniqueOrThrow({ where: { id }, include: { targets: true, items: true } });

export const GET = apiRoute(
  async (_req, { user, params }) => {
    const p = await ownedPost(user.id, params.id);
    return apiJson({ data: apiPost(await load(p.id)) });
  },
  { name: "posts.get", as: ({ params }) => ({ method: "GET", path: `/api/posts/${params.id}` }) },
);

/**
 * R1431: books a draft, or moves a booked post, to scheduledAt or into the next open queue slot ("schedule": "queue",
 * its own current time left out of the taken ones). The app's launch path, so the same checks and role rules apply.
 * R1438: `targets` changes options first (merged), so a booking in the same call is checked with them.
 */
export const PATCH = apiRoute(
  async (req, { user, params }) => {
    const raw = await readApiBody(req);
    return idempotent(req, realUserId(user), `v1:posts:${params.id}`, async () => {
      const body = postPatchBody.parse(JSON.parse(raw));
      if (body.targets) await setTargetOptions(user, params.id, body.targets);
      if (!body.scheduledAt && !body.schedule) return apiJson({ data: apiPost(await load((await ownedPost(user.id, params.id)).id)) });
      const r = await schedulePost(user, params.id, body.schedule ? { mode: "schedule", queue: true, confirmed: true } : { mode: "schedule", scheduledAt: new Date(body.scheduledAt!).toISOString(), confirmed: true }, "realistic");
      return apiJson({ data: apiPost(await load(r.post.id)), ...(r.queue ? { queue: apiQueue(r.queue) } : {}) });
    }, { fingerprint: sha256(raw) });
  },
  { name: "posts.update", limit: [30, 60_000], as: ({ params }) => ({ method: "POST", path: `/api/posts/${params.id}/launch` }) },
);

/**
 * Cancels the post the way the app's Unschedule / Stop does: a scheduled post goes back to a draft (its plan slot and
 * X allowance are given back), and one being sent stops every destination that hasn't reached its platform yet.
 */
export const DELETE = apiRoute(
  async (_req, { user, params }) => {
    const r = await unschedulePost(user, params.id);
    return apiJson({ data: apiPost(await load(r.post.id)), stopped: r.stopped, unscheduled: !!r.unscheduled });
  },
  { name: "posts.cancel", limit: [20, 60_000], as: ({ params }) => ({ method: "POST", path: `/api/posts/${params.id}/cancel` }) },
);
