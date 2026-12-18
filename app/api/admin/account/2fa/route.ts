import { z } from "zod";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { adminTwoStepStatus, disableAdminTwoStep, enableAdminTwoStep, regenerateAdminRecovery, startAdminSetup } from "@/lib/admin/two-factor";

/** R1521: an admin's own two-step sign-in (My account). Same actions as the creator one in /api/settings/2fa. */
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("setup") }),
  z.object({ action: z.literal("enable"), code: z.string().trim().min(1).max(40) }),
  z.object({ action: z.literal("disable"), code: z.string().trim().min(1).max(40) }),
  z.object({ action: z.literal("recovery"), code: z.string().trim().min(1).max(40) }),
]);

export const GET = adminRoute("overview", async (_req, { admin }) => json(await adminTwoStepStatus(admin.id)));

export const POST = adminRoute("overview", async (req, { admin }) => {
  const d = Body.parse(await req.json());
  if (d.action === "setup") return json(await startAdminSetup(admin.id));
  if (d.action === "enable") return json(await enableAdminTwoStep(admin.id, d.code));
  if (d.action === "disable") return json(await disableAdminTwoStep(admin.id, d.code));
  return json(await regenerateAdminRecovery(admin.id, d.code));
}, [10, 60_000]);

export const dynamic = "force-dynamic";
