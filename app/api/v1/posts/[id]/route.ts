import { apiJson, apiRoute } from "@/lib/api-v1";
import { apiPost } from "@/lib/api-v1-core";
import { db } from "@/lib/db";
import { ownedPost } from "@/lib/services";
import { unschedulePost } from "@/lib/posts/compose";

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
