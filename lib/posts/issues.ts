import "server-only";
import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { postFilter } from "@/lib/profiles";
import { inScope } from "@/lib/profiles-core";
import { failureCopy } from "@/lib/retention/publishing-push";
import { switchedOffFor } from "@/lib/social/switch";
import { dayKey } from "@/lib/client/tz";
import { ISSUE_DAYS, ISSUE_MAX, buildIssues, issueMark, type Issue } from "./issues-core";

/**
 * R1619: the Needs attention list for the signed-in studio (spec 19). Same scoping as Home and the calendar
 * (postFilter: the picked profile and a member's accounts); the rules are in issues-core.ts.
 */
const MOVING = ["pending", "queued", "uploading", "processing"];
/** Rows read before the rules drop some (a stop on a live post): enough to still fill ISSUE_MAX. */
const READ = ISSUE_MAX * 3;

export async function listIssues(user: { id: string; scope: string[] | null; timezone?: string | null }, now = new Date()): Promise<Issue[]> {
  const { where, accountIds } = await postFilter(user);
  const since = new Date(now.getTime() - ISSUE_DAYS * 86_400_000);
  const tz = user.timezone || "UTC";
  const [rows, accounts, off] = await Promise.all([
    db.postTarget.findMany({
      where: {
        post: { AND: [{ userId: user.id, archivedAt: null }, where] },
        OR: [{ platformStatus: "failed", updatedAt: { gte: since } }, { platformStatus: { in: MOVING }, retryAt: { not: null } }],
      },
      select: {
        id: true,
        postId: true,
        platform: true,
        platformStatus: true,
        errorCode: true,
        retryAt: true,
        updatedAt: true,
        socialAccountId: true,
        caption: true,
        socialAccount: { select: { username: true } },
        post: { select: { title: true, story: true, status: true, scheduledAt: true, targets: { where: { platformStatus: "published" }, select: { id: true }, take: 1 } } },
      },
      orderBy: { updatedAt: "desc" },
      take: READ,
    }),
    db.socialAccount.findMany({
      where: { userId: user.id, status: { not: "disconnected" } },
      select: { id: true, platform: true, username: true, status: true, refreshError: true, refreshErrorAt: true, updatedAt: true, accessToken: true, syncState: { select: { lastError: true, cooldownUntil: true } } },
      orderBy: { createdAt: "asc" },
    }),
    switchedOffFor(user.id).catch(() => [] as string[]),
  ]);
  // R1624: which sign-in an account is on, as a short one-way hash: a reconnect changes it, so an item put away before
  // comes back if that new sign-in ends too. The token itself never leaves this function.
  const signIn = new Map(accounts.map((a) => [a.id, createHash("sha256").update(a.accessToken).digest("hex").slice(0, 12)]));
  return buildIssues({
    now: now.getTime(),
    restricted: off,
    reason: (p, code) => failureCopy(p, code).body,
    targets: rows.map((t) => ({
      id: t.id,
      postId: t.postId,
      platform: t.platform,
      status: t.platformStatus,
      errorCode: t.errorCode,
      retryAt: t.retryAt,
      updatedAt: t.updatedAt,
      accountId: t.socialAccountId,
      handle: t.socialAccount?.username ?? null,
      postTitle: t.post.title,
      postText: t.caption ?? t.post.story,
      postStatus: t.post.status,
      postDay: t.post.scheduledAt ? dayKey(t.post.scheduledAt, tz) : null,
      postWentLive: t.post.targets.length > 0,
    })),
    accounts: accounts.filter((a) => inScope(accountIds, a.id)).map(({ accessToken: _token, ...a }) => ({ ...a, sync: a.syncState })),
  }).map((i) => ({ ...i, mark: issueMark(i, i.accountId ? signIn.get(i.accountId) : undefined) }));
}
