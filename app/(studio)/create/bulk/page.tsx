import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { accountView } from "@/lib/services";
import { entitlements } from "@/lib/billing/entitlements";
import { safeTz } from "@/lib/pip/range";
import { BulkPlanner } from "@/components/create/BulkPlanner";
import { BulkPostsPlanner } from "@/components/create/BulkPostsPlanner";
import { bulkKindOf } from "@/lib/posts/bulk";

export const dynamic = "force-dynamic";
export const metadata = { title: "Plan a batch" };

export default async function BulkPage(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const kind = bulkKindOf((await props.searchParams).kind);
  const user = (await getCurrentUser())!;
  // Every account this person may post to (a member only theirs), oldest first, so a manager can pick several.
  const [accounts, e] = await Promise.all([
    db.socialAccount.findMany({ where: { userId: user.id, status: { not: "disconnected" }, ...(user.scope ? { id: { in: user.scope } } : {}) }, orderBy: { createdAt: "asc" } }),
    entitlements(user.id),
  ]);
  const noX = e.xPostLimit < 0 ? e.planName : null;
  // Photo and text batches have their own planner (no CSV import: CSV rows name video files).
  if (kind !== "video") return <BulkPostsPlanner key={kind} kind={kind} accounts={accounts.map(accountView)} tz={safeTz(user.timezone)} noX={noX} />;
  // R1422: a CSV row naming X on a plan without X says so before anything is booked.
  return <BulkPlanner accounts={accounts.map(accountView)} tz={safeTz(user.timezone)} noX={noX} />;
}
