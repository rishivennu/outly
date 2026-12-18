import { db } from "@/lib/db";
import { json } from "@/lib/http";
import { adminRoute } from "@/lib/admin/route";
import { can } from "@/lib/admin/perms";

type Area = Parameters<typeof can>[1];
const AREA: Record<string, Area> = {
  payment_failed: "payments", subscription_new: "payments", subscription_renewed: "payments", payment_review: "payments", refund: "payments", topup: "payments", subscriptions: "payments",
  ticket_new: "tickets", ticket_urgent: "tickets", live_request: "live", live_urgent: "live",
  plan_changed: "pricing", campaign: "pricing", grant: "plans", referral: "referrals",
  integration: "integrations", agent_config: "agent", account: "users", fair_use: "users", retention: "retention", growth: "growth",
  site: "site", maintenance: "site", waitlist: "site", updates: "site", founding: "site", beta: "site", notify_pause: "site", notify_test: "site", notify_retry: "site",
  intelligence: "intelligence", costs: "costs", workshop: "workshops", partner: "partners", partner_application: "partners",
  behavior_analysis: "insights", app_crash: "appAnalytics", storage: "health",
};
/** R1520: an event kind nobody mapped goes to super admins only (the team area), never to every role. */
const areaOf = (kind: string): Area => AREA[kind] ?? (kind.startsWith("blog.") ? "content" : kind.startsWith("watchdog_") ? "health" : "team");

/** Polled every 15 s by the bell. Each role only sees events for areas it can open. */
export const GET = adminRoute("overview", async (req, { admin }) => {
  const since = req.nextUrl.searchParams.get("since");
  const rows = await db.adminEvent.findMany({ where: since ? { createdAt: { gt: new Date(since) } } : {}, orderBy: { createdAt: "desc" }, take: 30 });
  return json({ events: rows.filter((e) => can(admin.role, areaOf(e.kind))), now: new Date().toISOString() });
}, [30, 60_000]);

export const dynamic = "force-dynamic";
