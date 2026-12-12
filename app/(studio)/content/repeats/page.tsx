import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { featureOn } from "@/lib/release3";
import { listRules } from "@/lib/recycle/rules";
import { RepeatsView } from "@/components/recycle/RepeatsView";

export const dynamic = "force-dynamic";
/** With the switch off the page is a 404, so the tab should not still say "Repeats". */
export async function generateMetadata() {
  return { title: (await featureOn("recycling")) ? "Repeats" : "Page not found" };
}

/** R1447: the studio's repeats (automatic reposting). Only while the Release 3 switch is on; editors can look, not change. */
export default async function RepeatsPage() {
  if (!(await featureOn("recycling"))) notFound();
  const user = (await getCurrentUser())!;
  return <RepeatsView initial={await listRules(user)} canManage={user.role !== "editor"} />;
}
