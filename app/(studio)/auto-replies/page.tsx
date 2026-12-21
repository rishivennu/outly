import { getCurrentUser } from "@/lib/auth";
import { autoRepliesHome } from "@/lib/auto-replies/store";
import { AutoRepliesView } from "@/components/auto-replies/AutoRepliesView";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Auto-replies" };
}

/**
 * R1455: keyword auto-replies (a comment with a chosen word gets a public reply and a private message). R1464: a studio
 * section of its own (it was under Agent), with a dashboard on top: what every rule sent, day by day in the creator's
 * zone. The first read comes with the page; a failed read is not fatal, the view asks /api/auto-replies itself.
 * Editors see it, read only.
 */
export default async function AutoRepliesPage(props: { searchParams: Promise<{ account?: string }> }) {
  const { account } = await props.searchParams;
  const user = (await getCurrentUser())!;
  // R1552: a reload keeps the account picked (?account=); an id that is not listed for this person reads as all of them.
  const initial = await autoRepliesHome(user.id, user.scope, user.timezone, { account: typeof account === "string" ? account.slice(0, 40) : null }).catch(() => null);
  return <AutoRepliesView initial={initial} canEdit={user.role !== "editor"} />;
}
