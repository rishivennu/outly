import { notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { communityOn, communityStats } from "@/lib/community/stats";
import { communityView } from "@/lib/community/core";
import { ownerIsSuperAdmin } from "@/lib/social/keys";
import { placePoint } from "@/lib/geo-points";
import { mapPoint } from "@/lib/marketing/facts-map";
import { CommunityLive } from "@/components/community/CommunityLive";

export const dynamic = "force-dynamic";

export function generateMetadata() {
  return { title: "Live" };
}

/**
 * R1479: the Live tab. Shown while the admin switch is on (Admin > Social platforms, Studio sections), or to a super
 * admin who owns this studio, to try it first. Anyone else gets the 404 page, as for a page that does not exist yet.
 */
export default async function LivePage() {
  const user = (await getCurrentUser())!;
  const open = (await communityOn().catch(() => false)) || (await ownerIsSuperAdmin(user.id).catch(() => false));
  if (!open) notFound();
  const stats = await communityStats().catch(() => null);
  return <CommunityLive view={stats ? communityView(stats, (cc) => placePoint(cc), mapPoint) : null} />;
}
