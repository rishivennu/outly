import { isLibraryStatus, libraryBatches, libraryCounts, libraryPage } from "@/lib/posts/library";
import { cleanBatchId, isLibrarySort, isPlatformId } from "@/components/content/content-view";
import { ALL_PROFILES, readPick } from "@/lib/accounts-bar-core";
import { db } from "@/lib/db";
import { json, route } from "@/lib/http";
import { postView } from "@/lib/services";
import { postFilter } from "@/lib/profiles";
import { savePost } from "@/lib/posts/compose";
import { pickedPosts } from "@/lib/posts/pick-server";
import { nativeClient } from "@/lib/native-client";

export const dynamic = "force-dynamic";

export const GET = route(async (req, { user }) => {
  const status = req.nextUrl.searchParams.get("status");
  // The command palette only needs names: no media, no signed URLs, so it stays cheap.
  if (req.nextUrl.searchParams.get("brief") === "1") {
    const rows = await db.post.findMany({ where: { userId: user.id, archivedAt: null, ...(await postFilter(user)).where }, select: { id: true, title: true, hook: true, status: true, scheduledAt: true, publishedAt: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 200 });
    return json({
      posts: rows.map((p) => ({
        id: p.id,
        title: (p.title || p.hook || "Untitled post").split("\n")[0].slice(0, 90),
        status: p.status,
        at: (p.status === "scheduled" ? p.scheduledAt : p.publishedAt ?? p.updatedAt)?.toISOString() ?? null,
      })),
    });
  }
  // R1624: ?account=id,id (or "all"): the profiles picked on the Content page. Without it (the phone app), Home's pick as before.
  const account = req.nextUrl.searchParams.get("account");
  const picked = async () => (account === null ? undefined : pickedPosts(user, readPick(account), account === ALL_PROFILES));
  // R1558: the Content toolbar's Batch filter (distinct batches of the active library, newest first).
  if (req.nextUrl.searchParams.get("batches") === "1") return json({ batches: await libraryBatches(user, await picked()) });
  // 1091: the Content library's "Load more" (cursor = id of the last post shown).
  // 1148: `q` searches the whole library (the search box, when not every post is loaded yet).
  if (req.nextUrl.searchParams.get("library") === "1") {
    const cursor = req.nextUrl.searchParams.get("cursor");
    const q = req.nextUrl.searchParams.get("q");
    // R1558: ?sort=, ?platform= and ?batch= (the toolbar), each checked; anything else reads as not set.
    const sp = req.nextUrl.searchParams;
    const sort = sp.get("sort");
    const platform = sp.get("platform");
    const more = { sort: isLibrarySort(sort) ? sort : null, platform: isPlatformId(platform) ? platform : null, batch: cleanBatchId(sp.get("batch")) };
    const where = await picked();
    const page = await libraryPage(user, cursor, undefined, where, isLibraryStatus(status) ? status : null, q, more);
    // The native app asks for the filter chip counts with the first page (the web gets them from the server component).
    const counts = cursor == null && !q && req.nextUrl.searchParams.get("counts") === "1" ? await libraryCounts(user, where) : undefined;
    return json(counts ? { ...page, counts } : page);
  }
  const posts = await db.post.findMany({
    where: { userId: user.id, archivedAt: null, ...(await postFilter(user)).where, ...(status && status !== "all" ? { status: status === "failed" ? { in: ["failed", "partial"] } : status } : {}) },
    include: { targets: true, media: true, items: { include: { media: true }, orderBy: { position: "asc" } } },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  return json({ posts: await Promise.all(posts.map(postView)) });
});

/** Create or update a draft. Content is saved; nothing is sent until /launch with confirmed=true. R1424: lib/posts/compose.ts. */
export const POST = route(async (req, { user }) => json(await savePost(user, await req.json(), { native: nativeClient(req) })));
