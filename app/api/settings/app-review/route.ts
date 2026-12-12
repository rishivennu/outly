import { json, route } from "@/lib/http";
import { submitAppReview, withdrawAppReview } from "@/lib/marketing/app-reviews";

export const PUT = route(async (req, { user }) => json({ review: await submitAppReview(user, await req.json()) }), { limit: [8, 60_000] });
export const DELETE = route(async (_req, { user }) => {
  await withdrawAppReview(user);
  return json({ ok: true });
}, { limit: [8, 60_000] });
