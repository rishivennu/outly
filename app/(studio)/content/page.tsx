import { getCurrentUser } from "@/lib/auth";
import { cleanPick, orderProfiles, readPick } from "@/lib/accounts-bar-core";
import { activeProfile, listProfiles } from "@/lib/profiles";
import { libraryBatches, libraryCounts, libraryPage } from "@/lib/posts/library";
import { pickedPosts } from "@/lib/posts/pick-server";
import { ContentLibrary } from "@/components/content/ContentLibrary";
import { PageFresh } from "@/components/shell/PageFresh";

export const dynamic = "force-dynamic";
export const metadata = { title: "Content" };

/** 1091: first page only (48 posts); the rest arrive through "Load more" (see lib/posts/library.ts). */
export default async function ContentPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = (await getCurrentUser())!;
  const sp = await props.searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  // R1624: the page's own profile pick: ?account= first, an older ?platform= link as every profile of that platform,
  // else the profile picked on Home, shown as picked in the bar.
  const profiles = await listProfiles(user.id, user.scope);
  const [account, platform] = [one(sp.account), one(sp.platform)];
  const asked = account !== null ? readPick(account) : platform ? profiles.filter((p) => p.platform === platform).map((p) => p.id) : null;
  const home = await activeProfile(user, profiles);
  const pick = cleanPick(asked ?? (home ? [home.id] : []), orderProfiles(profiles));
  const where = await pickedPosts(user, pick, true);
  const accounts = profiles.map(({ id, platform, username, displayName, avatar, status }) => ({ id, platform, username, displayName, avatar, status }));
  // R1558: the Batch filter's list comes with the first page (one groupBy).
  const [page, counts, batches] = await Promise.all([libraryPage(user, null, undefined, where), libraryCounts(user, where), libraryBatches(user, where)]);
  // 1114: may open from the background preload; brings itself up to date when that copy is 2 minutes old.
  return (
    <>
      <PageFresh renderedAt={Date.now()} maxAge={120_000} />
      <ContentLibrary initial={page.posts} views={page.views} counts={counts} nextCursor={page.nextCursor} batches={batches} accounts={accounts} pick={pick} asked={asked !== null} homePicked={!!home} />
    </>
  );
}
