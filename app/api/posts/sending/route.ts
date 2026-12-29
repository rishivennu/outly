import { db } from "@/lib/db";
import { json, route } from "@/lib/http";
import { previewUrl } from "@/lib/media/preview";

export const dynamic = "force-dynamic";

/**
 * The publishing tracker's feed (1139, was the sending pill's small summary in 10-16g).
 * Your posts that are sending right now, plus any that settled in the last few minutes so a screen can say how
 * it ended. With ?id=<postId> it answers for that one post whatever state it is in, which is what the posting
 * screen uses for the facts a PostView doesn't carry: which account each destination goes to, and when the
 * platform last told us something. R1478: a post still "publishing" after STUCK_MS is no longer dropped without a word:
 * up to three come back separately under `stuck` (each flagged stuck: true), so the tracker can say it is taking
 * longer than usual. `posts` keeps its meaning, so the pollers don't spin on a post that isn't moving.
 *
 * Everything here is read from the database rows the publishers wrote. There is no progress figure because no
 * platform reports one; `progress` exists in the shape for the day one does, and is left out until then.
 */
const SETTLED_MS = 180_000;
const STUCK_MS = 6 * 3600_000;

const SELECT = {
  id: true,
  title: true,
  hook: true,
  story: true,
  status: true,
  format: true,
  updatedAt: true,
  media: { select: { id: true, thumbnailKey: true, storageKey: true, mimeType: true } },
  items: { orderBy: { position: "asc" }, take: 1, select: { media: { select: { id: true, thumbnailKey: true, storageKey: true, mimeType: true } } } },
  targets: {
    orderBy: { platform: "asc" },
    select: {
      id: true,
      platform: true,
      platformStatus: true,
      platformUrl: true,
      errorCode: true,
      practice: true,
      title: true,
      caption: true,
      updatedAt: true,
      retryAt: true,
      publishRequestedAt: true,
      socialAccount: { select: { displayName: true, username: true, avatar: true } },
    },
  },
} as const;

type Thumb = { id: string; thumbnailKey: string | null; storageKey: string; mimeType: string } | null | undefined;

/** The picture to show: the video's frame, or the photo itself (R1387: through the owner-checked preview path). */
const thumbUrl = (m: Thumb) => (m ? previewUrl(m, "thumb") : null);

const line = (s: string | null | undefined, max: number) => {
  const first = (s ?? "").split("\n").find((x) => x.trim()) ?? "";
  return first.trim() ? first.trim().slice(0, max) : null;
};

export const GET = route(
  async (req, { user }) => {
    const id = new URL(req.url).searchParams.get("id");
    const now = Date.now();
    const stuckSince = new Date(now - STUCK_MS);
    const rows = await db.post.findMany({
      where: id
        ? { id, userId: user.id }
        : {
            userId: user.id,
            OR: [
              { status: "publishing", updatedAt: { gt: stuckSince } },
              { status: { in: ["published", "partial", "failed"] }, updatedAt: { gt: new Date(now - SETTLED_MS) } },
            ],
          },
      orderBy: { updatedAt: "desc" },
      take: id ? 1 : 5,
      select: SELECT,
    });
    const stuckRows = id
      ? []
      : await db.post.findMany({ where: { userId: user.id, status: "publishing", updatedAt: { lte: stuckSince } }, orderBy: { updatedAt: "desc" }, take: 3, select: SELECT });
    const shape = async (p: (typeof rows)[number]) => ({
      id: p.id,
      title: line(p.title || p.hook, 60) ?? "Your post",
      caption: line(p.targets.find((t) => t.caption)?.caption ?? p.story, 160),
      thumbnailUrl: (await thumbUrl(p.media)) ?? (await thumbUrl(p.items[0]?.media)),
      format: p.format ?? "video",
      status: p.status,
      updatedAt: p.updatedAt.toISOString(),
      stuck: p.status === "publishing" && p.updatedAt <= stuckSince,
      targets: p.targets.map((t) => ({
        id: t.id,
        platform: t.platform,
        status: t.platformStatus,
        errorCode: t.errorCode,
        url: t.platformUrl,
        updatedAt: t.updatedAt.toISOString(),
        retryAt: t.retryAt?.toISOString() ?? null,
        publishRequested: !!t.publishRequestedAt,
        practice: t.practice,
        caption: line(t.title || t.caption, 160),
        account: t.socialAccount ? { name: t.socialAccount.displayName || t.socialAccount.username || "Connected account", username: t.socialAccount.username, avatar: t.socialAccount.avatar } : null,
      })),
    });
    const [posts, stuck] = await Promise.all([Promise.all(rows.map(shape)), Promise.all(stuckRows.map(shape))]);
    return json({ posts, stuck });
  },
  { limit: [240, 60_000] },
);
