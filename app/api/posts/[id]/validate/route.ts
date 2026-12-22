import { HttpError, json, route } from "@/lib/http";
import { launchReadiness } from "@/lib/posts/readiness-server";

export const dynamic = "force-dynamic";

/**
 * R1571: the authoritative readiness check, a dry run: every blocking issue for sending this post now
 * (`mode=now`) or booking it at `at` (`mode=schedule&at=`), each with its platform and account, plus the warnings
 * and the post's revision. Nothing changes. The launch route runs the same check again right before it sends.
 */
export const GET = route(
  async (req, { user, params }) => {
    const q = req.nextUrl.searchParams;
    const mode = q.get("mode") === "schedule" ? "schedule" : "now";
    const raw = q.get("at");
    const at = raw ? new Date(raw) : null;
    if (mode === "schedule" && raw && !Number.isFinite(at!.getTime())) throw new HttpError(400, "Pick a date and time.", "VALIDATION");
    return json(await launchReadiness(user.id, params.id, mode, at));
  },
  { limit: [120, 60_000] },
);
