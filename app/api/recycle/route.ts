import { json, route } from "@/lib/http";
import { createRule, listRules, repeatOptions } from "@/lib/recycle/rules";

export const dynamic = "force-dynamic";

/** R1447: ?postId= is what the Repeat sheet needs for one post; without it, the Repeats list. */
export const GET = route(async (req, { user }) => {
  const postId = req.nextUrl.searchParams.get("postId");
  return json(postId ? await repeatOptions(user, postId) : { rules: await listRules(user) });
});

/** Sets a post repeating every N weeks, M times (Release 3 switch "recycling"; editors can't). */
export const POST = route(
  async (req, { user }) => {
    const rule = await createRule(user, await req.json());
    return json({ rule: { id: rule.id, status: rule.status, nextAt: rule.nextAt.toISOString() } }, { status: 201 });
  },
  { limit: [30, 3_600_000] },
);
