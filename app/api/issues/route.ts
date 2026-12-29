import { json, route } from "@/lib/http";
import { listIssues } from "@/lib/posts/issues";

export const dynamic = "force-dynamic";

/** R1619: the Needs attention list (lib/posts/issues.ts), scoped like Home and the calendar. */
export const GET = route(async (_req, { user }) => json({ issues: await listIssues(user) }), { limit: [120, 60_000] });
