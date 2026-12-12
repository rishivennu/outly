import { adminRoute } from "@/lib/admin/route";
import { json } from "@/lib/http";
import { moderateAppReview } from "@/lib/marketing/app-reviews";

export const PATCH = adminRoute<{ params: { userId: string } }>("site", async (req, { params, admin }) => {
  await moderateAppReview(params.userId, admin.id, await req.json());
  return json({ ok: true });
});
