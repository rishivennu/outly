import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { accountView } from "@/lib/services";
import { entitlements } from "@/lib/billing/entitlements";
import { safeTz } from "@/lib/pip/range";
import { BulkPlanner } from "@/components/create/BulkPlanner";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan a batch" };

export default async function BulkPage() {
  const user = (await getCurrentUser())!;
  // Every account this person may post to (a member only theirs), oldest first, so a manager can pick several.
  const [accounts, e] = await Promise.all([
    db.socialAccount.findMany({ where: { userId: user.id, status: { not: "disconnected" }, ...(user.scope ? { id: { in: user.scope } } : {}) }, orderBy: { createdAt: "asc" } }),
    entitlements(user.id),
  ]);
  // R1422: a CSV row naming X on a plan without X says so before anything is booked.
  return <BulkPlanner accounts={accounts.map(accountView)} tz={safeTz(user.timezone)} noX={e.xPostLimit < 0 ? e.planName : null} />;
}
