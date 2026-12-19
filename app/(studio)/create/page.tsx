import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { accountAuth, accountView, mediaView, ownedPost, postView, type MediaView, type PostView } from "@/lib/services";
import { missingPublishScope } from "@/lib/posts/destinations-core";
import { composerAccounts, composerChoices, platformAccounts, postFilter } from "@/lib/profiles";
import { inLibraryView } from "@/lib/media/reach";
import { CreateWorkspace } from "@/components/create/CreateWorkspace";
import { FormatComposer } from "@/components/create/FormatComposer";
import { entitlements } from "@/lib/billing/entitlements";
import { isDocumentFormat, isSlideFormat, isTextFormat, type PostFormat } from "@/lib/formats";
import { featureOn } from "@/lib/release3";

export const dynamic = "force-dynamic";
export const metadata = { title: "Create" };

/** R1492: an account as Launch lists it, with its token health, so one that can't post is named before anything is sent. */
function launchView(a: Parameters<typeof accountView>[0]) {
  const auth = accountAuth(a);
  return { ...accountView(a), needsReauth: auth.needsReauth, noPublish: missingPublishScope(a.platform, auth.scopes) };
}

/**
 * R1533: the accounts the creator's last video post went to (one row per account), so a new post can offer the same
 * ones on Everywhere. Only posts under the current profile pick and member scope count. Never in the way: a lookup
 * that fails offers nothing.
 */
async function lastTargets(user: Parameters<typeof postFilter>[0]) {
  try {
    const { where } = await postFilter(user);
    const last = await db.post.findFirst({
      where: { userId: user.id, format: "video", launchedAt: { not: null }, AND: [where, { targets: { some: { socialAccountId: { not: null } } } }] },
      orderBy: { launchedAt: "desc" },
      select: { targets: { where: { socialAccountId: { not: null } }, select: { platform: true, socialAccountId: true } } },
    });
    return (last?.targets ?? []).flatMap((t) => (t.socialAccountId ? [{ platform: t.platform, accountId: t.socialAccountId }] : []));
  } catch {
    return [];
  }
}

export default async function CreatePage(props: { searchParams: Promise<Record<string, string | undefined>> }) {
  const searchParams = await props.searchParams;
  const user = (await getCurrentUser())!;
  let post: PostView | null = null;
  // 1037: one account per platform, the one this post is pinned to, else the picked profile, else the default;
  // a member only ever gets accounts they were given.
  const pinned: Record<string, string | null> = {};
  if (searchParams.post) {
    try {
      const raw = await ownedPost(user.id, searchParams.post);
      for (const t of raw.targets) pinned[t.platform] ??= t.socialAccountId;
      post = await postView(raw);
    } catch {
      post = null;
    }
  }
  const [accounts, choices] = await Promise.all([composerAccounts(user, pinned), composerChoices(user)]);
  // R1373: /create?media=<id> starts a new post from a file already in the media library, so nothing is uploaded
  // twice. Only a finished file of this studio that is not in Trash and that this person's library lists right
  // now (not another workspace's file, not one a limited member can't see); anything else opens Create as usual.
  let fromLibrary: MediaView | null = null;
  if (!post && !searchParams.post && !searchParams.local && searchParams.media) {
    const m = await db.media.findFirst({ where: { id: searchParams.media.slice(0, 40), userId: user.id, deletedAt: null, status: { notIn: ["failed", "uploading"] } } });
    if (m && (await inLibraryView(user, m))) fromLibrary = await mediaView(m);
  }
  // 1131: Instagram Stories, photos and carousels have their own composer (no story, hooks or per-platform copy).
  // A photo from the library can only be a photo post, so it opens that composer even without ?format=.
  // R1425: a text post (?format=text, or a saved one) opens it too, with no file.
  // R1445: a LinkedIn document (?format=document, or a PDF from the library) while document posts are open.
  const docAsked = isDocumentFormat(searchParams.format) || fromLibrary?.kind === "document";
  const docs = docAsked && (await featureOn("linkedinPdf"));
  const asked = docs ? ("document" as const) : isSlideFormat(searchParams.format) || (isTextFormat(searchParams.format) && !fromLibrary) ? searchParams.format : fromLibrary?.kind === "image" ? "photo" : null;
  const slideFormat = post ? (post.format !== "video" ? (post.format as Exclude<PostFormat, "video">) : null) : asked;
  if (slideFormat) {
    const [choices, plan] = await Promise.all([platformAccounts(user, "instagram").then((xs) => xs.map(accountView)), entitlements(user.id)]);
    // A single photo post takes a photo; a story or carousel takes either; a text post takes none.
    // R1445: a PDF only opens as a document, and a document takes only a PDF.
    const first = fromLibrary && slideFormat !== "text" && (fromLibrary.kind === "document") === (slideFormat === "document") && (fromLibrary.kind === "image" || slideFormat !== "photo") ? fromLibrary : null;
    return <FormatComposer key={post?.id ?? `new-${slideFormat}`} accounts={accounts.map(accountView)} choices={choices} initialPost={post} initialFormat={slideFormat} tz={user.timezone} connected={searchParams.connected ?? null} initialMedia={first} noX={plan.xPostLimit < 0 ? plan.planName : null} />;
  }
  // A story to start from: text shared from another app, or an idea picked from the idea bank on Home.
  let initialStory: string | null = null;
  if (!post && searchParams.idea) {
    const idea = await db.idea.findFirst({ where: { id: searchParams.idea, userId: user.id }, select: { text: true } });
    initialStory = idea?.text ?? null;
  } else if (!post && searchParams.text) initialStory = searchParams.text.slice(0, 600);
  const lastUsed = !post && !searchParams.post && !searchParams.local ? await lastTargets(user) : null;
  return (
    <CreateWorkspace
      key={post?.id ?? searchParams.local ?? searchParams.idea ?? "new"}
      accounts={accounts.map(accountView)}
      choices={choices.map(launchView)}
      initialPost={post}
      tz={user.timezone}
      connected={searchParams.connected ?? null}
      connectError={searchParams.connect_error ?? null}
      initialStory={initialStory}
      shared={searchParams.shared ?? null}
      restoreLocal={post ? null : (searchParams.local ?? null)}
      missingPostId={!post && searchParams.post ? searchParams.post : null}
      recId={post || searchParams.post || searchParams.local ? null : searchParams.clip ? null : (searchParams.rec?.slice(0, 40) ?? null)}
      clipId={post || searchParams.post || searchParams.local ? null : (searchParams.clip?.slice(0, 40) ?? null)}
      libraryMedia={fromLibrary?.kind === "video" && !searchParams.clip ? fromLibrary : null}
      lastUsed={lastUsed}
    />
  );
}
