import { ProfileReview } from "@/components/analytics/ProfileReview";
import { readPick } from "@/lib/accounts-bar-core";
import { getCurrentUser } from "@/lib/auth";
import { listProfiles } from "@/lib/profiles";

export const dynamic = "force-dynamic";
export const metadata = { title: "Profile Review" };

/**
 * 1171: the profile review in its own place (it used to be the last section of Analytics). The session is
 * checked by the middleware and the studio layout; the review itself comes from GET /api/analytics/review, the
 * live counter from /api/analytics/live, both scoped to the signed-in account on the server.
 * R1624: the accounts for the profiles bar come with the page (a failed read only costs the bar); ?account= opens on
 * the profiles it names. Practice accounts have no numbers to review, so they are not listed.
 */
export default async function ProfileReviewPage(props: { searchParams: Promise<{ account?: string | string[] }> }) {
  const { account } = await props.searchParams;
  const user = (await getCurrentUser())!;
  const accounts = await listProfiles(user.id, user.scope)
    .then((ps) => ps.filter((p) => !p.mock).map(({ id, platform, username, displayName, avatar, status }) => ({ id, platform, username, displayName, avatar, status })))
    .catch(() => []);
  return (
    <div className="page-frame pb-20 pt-6 lg:pt-10">
      <ProfileReview accounts={accounts} asked={typeof account === "string" ? readPick(account) : undefined} />
    </div>
  );
}
