import { HttpError, json, route } from "@/lib/http";
import { currentReview, deepReview, ReviewError } from "@/lib/live/review";
import { chargeAi } from "@/lib/ai-quota";
import { realUserId, type SessionUser } from "@/lib/auth";
import { pickInScope, readPick } from "@/lib/accounts-bar-core";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** R1624: ?account=id,id: the profiles picked, inside what this person may see. Without it, all of those. */
const covered = (req: { nextUrl: { searchParams: URLSearchParams } }, user: Pick<SessionUser, "scope">) => pickInScope(readPick(req.nextUrl.searchParams.get("account")), user.scope);

/** The review on load: the saved Gemini review while fresh, otherwise the rules review from the numbers. */
export const GET = route(async (req, { user }) => json(await currentReview(user.id, covered(req, user))), { limit: [30, 60_000] });

/** Runs the Gemini deep review now. */
export const POST = route(
  async (req, { user }) => {
    await chargeAi(realUserId(user), "ai", undefined, undefined, "other");
    try {
      return json({ review: await deepReview(user.id, covered(req, user)), ai: true, stale: false });
    } catch (e) {
      if (!(e instanceof ReviewError)) throw e;
      const status = e.code === "NO_AI" ? 503 : e.code === "TOO_SOON" ? 429 : e.code === "NO_DATA" ? 409 : 502;
      if (e.retryAt) return json({ error: e.message, code: e.code, retryAt: e.retryAt }, { status });
      throw new HttpError(status, e.message, e.code);
    }
  },
  { limit: [6, 60_000] },
);
