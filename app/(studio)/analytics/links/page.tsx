import { getCurrentUser } from "@/lib/auth";
import { db } from "@/lib/db";
import { bioEditor } from "@/lib/bio";
import { shortLinks } from "@/lib/short-links";
import { LinksView } from "@/components/links/LinksView";

export const dynamic = "force-dynamic";
export const metadata = { title: "Links" };

/** R1458: Analytics, Links. Short links for the whole team; the link-in-bio numbers for the owner (it is their page). */
export default async function LinksPage() {
  const user = (await getCurrentUser())!;
  const tz = (await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { timezone: true } })).timezone;
  const [links, bio] = await Promise.all([shortLinks(user.id, tz), user.actor ? null : bioEditor(user.id)]);
  const canManage = user.role !== "editor";
  return <LinksView initial={links} canManage={canManage} bio={bio ? { published: bio.published, views: bio.chart.viewTotal, taps: bio.chart.tapTotal } : null} />;
}
