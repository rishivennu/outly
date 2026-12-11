import { getCurrentUser } from "@/lib/auth";
import { autoRepliesHome } from "@/lib/auto-replies/store";
import { AutoRepliesView } from "@/components/auto-replies/AutoRepliesView";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Auto-replies" };
}

/**
 * R1455: keyword auto-replies (a comment with a chosen word gets a public reply and a private message). The first read
 * comes with the page; a failed read is not fatal, the view asks /api/auto-replies itself. Editors see it, read only.
 */
export default async function AutoRepliesPage() {
  const user = (await getCurrentUser())!;
  const initial = await autoRepliesHome(user.id, user.scope).catch(() => null);
  return <AutoRepliesView initial={initial} canEdit={user.role !== "editor"} />;
}
