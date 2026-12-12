import { z } from "zod";
import { HttpError, json } from "@/lib/http";
import { ADMIN_SUBDOMAIN } from "@/lib/hosts";
import { adminEvent, adminRoute } from "@/lib/admin/route";
import { startViewAs } from "@/lib/view-as";
import { VIEW_AS_REASON_MAX, VIEW_AS_REASON_MIN } from "@/lib/view-as-core";

export const dynamic = "force-dynamic";

const Body = z.object({
  userId: z.string().min(1).max(40),
  reason: z.string().trim().min(VIEW_AS_REASON_MIN, "Say why you need to look, for the audit log.").max(VIEW_AS_REASON_MAX),
});

/** R1459: start viewing a creator's studio, read only, for 30 minutes (support and super admins). */
export const POST = adminRoute(
  "users",
  async (req, { admin }) => {
    // The cookie belongs to the main site; started on the admin subdomain it would never reach the studio.
    if ((req.headers.get("host") ?? "").toLowerCase().split(":")[0] === ADMIN_SUBDOMAIN) throw new HttpError(409, "View as works from the admin console on the main site, not on its own subdomain.", "VIEW_AS_HOST");
    const b = Body.parse(await req.json());
    const u = await startViewAs(admin, b.userId, b.reason);
    await adminEvent("account", `${admin.name} is viewing Outlly as ${u.email}`, b.reason, "/admin/users");
    return json({ to: "/home" });
  },
  [20, 60_000],
);
