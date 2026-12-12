import { json, route } from "@/lib/http";
import { referralSummary } from "@/lib/referral";
import { realUserId } from "@/lib/auth";

export const dynamic = "force-dynamic";

// R1459: an admin viewing as the creator sees their link, and never makes one for them.
export const GET = route(async (_req, { user }) => json(await referralSummary(realUserId(user), { make: !user.viewAs })));
