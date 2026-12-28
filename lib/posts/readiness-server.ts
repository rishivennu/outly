import "server-only";
import { isPlatform, PLATFORM_META, type Platform } from "../domain";
import { HttpError } from "../http";
import { formatIssues, isPostFormat, type PostFormat } from "../formats";
import { accountAuth, accountForTarget, connectedAccounts, destinationName, ownedPost } from "../services";
import { requestScope } from "../profiles";
import { isApproved, NEEDS_APPROVAL_MESSAGE } from "../review";
import { publisherForAccount } from "../social/registry";
import { firstSwitchedOff, switchedOffRefusal } from "../social/switch";
import { missingPublishScope } from "./destinations-core";
import { checkPostSchedule } from "./guard-server";
import { copyLimitIssues, type TargetCopy } from "./limits";
import { looksLikeFilename } from "../captions/multilingual-core";

/**
 * R1571: the authoritative "can this go now?" for one saved post, run before it is approved, booked or sent. It never
 * changes anything. Every destination is checked on its own: its account (connected, the token still good, posting
 * allowed by the grants the platform really gave), its platform (open on Outlly), its words and its media against
 * the platform's rules, a team approval where one is required and, for a booking, the time (lib/posts/guard-server).
 * `revision` is the post's updatedAt: a launch that names it is refused if the post changed since (see assertRevision).
 */
const PLATFORM_NAME = (p: Platform) => PLATFORM_META[p].name;

export type ReadinessArea = "copy" | "media" | "account" | "schedule" | "destinations" | "approval" | "post";
export interface ReadinessIssue {
  code: string;
  message: string;
  area: ReadinessArea;
  platform?: Platform;
  accountId?: string | null;
  severity: "blocking" | "warning";
}
export interface Readiness {
  ok: boolean;
  issues: ReadinessIssue[];
  warnings: ReadinessIssue[];
  revision: string;
}

export async function launchReadiness(userId: string, postId: string, mode: "now" | "schedule", at: Date | null): Promise<Readiness> {
  const post = await ownedPost(userId, postId);
  const issues: ReadinessIssue[] = [];
  const warnings: ReadinessIssue[] = [];
  const block = (i: Omit<ReadinessIssue, "severity">) => issues.push({ ...i, severity: "blocking" });
  if (["publishing", "published"].includes(post.status)) block({ code: "already_sent", area: "post", message: "This one has already gone out." });
  const toSend = post.targets.filter((t) => t.platformStatus !== "published" && isPlatform(t.platform));
  if (!toSend.length) block({ code: "no_targets", area: "destinations", message: post.targets.length ? "It's already live everywhere you picked." : "Pick at least one place to send it." });
  if (!(await isApproved(post))) block({ code: "needs_approval", area: "approval", message: NEEDS_APPROVAL_MESSAGE });

  for (const p of [...new Set(toSend.map((t) => t.platform))]) {
    const off = await firstSwitchedOff(userId, [p]);
    if (off) block({ code: "platform_off", area: "destinations", platform: p as Platform, message: switchedOffRefusal(off) });
  }

  const [accounts, scope] = await Promise.all([connectedAccounts(userId), requestScope(userId)]);
  const format: PostFormat = isPostFormat(post.format) ? post.format : "video";
  const slides = post.items.length ? post.items.map((i) => i.media) : post.media ? [post.media] : [];
  for (const t of toSend) {
    const platform = t.platform as Platform;
    const account = accountForTarget(t, accounts.all, scope, post.targets);
    const who = destinationName(t.platform, t.socialAccountId, accounts.all);
    if (!account) block({ code: "not_connected", area: "account", platform, accountId: t.socialAccountId, message: `${who} isn't connected. Connect it, or take it off this post.` });
    else if (account.status !== "connected") block({ code: "not_connected", area: "account", platform, accountId: account.id, message: `${who} needs you to reconnect first.` });
    else {
      const auth = accountAuth(account);
      if (auth.needsReauth) block({ code: "token_expired", area: "account", platform, accountId: account.id, message: `${who} signed Outlly out. Reconnect it to post here.` });
      else if (missingPublishScope(platform, auth.scopes)) block({ code: "missing_permission", area: "account", platform, accountId: account.id, message: `${who} didn't give Outlly permission to post. Reconnect it and allow posting.` });
    }
    // R1600: a failed caption never goes out as the video's file name ("IMG_2031", "reel final v2.mp4").
    const words = [t.caption, t.description, platform === "youtube" ? t.title : null];
    if (words.some((w) => looksLikeFilename(w, post.media?.originalFilename))) block({ code: "caption_needed", area: "copy", platform, accountId: account?.id ?? null, message: `Caption needed: the ${PLATFORM_NAME(platform)} caption is only the video's file name.` });
    // Schedule mode gets the words and media checks from checkPostSchedule below, with the time ones.
    if (mode === "schedule" && at) continue;
    for (const l of copyLimitIssues(t as unknown as TargetCopy, format)) block({ code: "platform_limit", area: "copy", platform, accountId: account?.id ?? null, message: l.message });
    if (!account) continue;
    let publisher: ReturnType<typeof publisherForAccount> | null = null;
    try {
      publisher = publisherForAccount(platform, account);
    } catch {
      publisher = null; // no app keys for a real account: launch says so itself
    }
    const checks = format === "video" ? (publisher && post.media ? publisher.validateMedia(post.media) : []) : formatIssues(platform, format, slides);
    for (const c of checks) if (c.level === "error") block({ code: "platform_limit", area: "media", platform, accountId: account.id, message: c.message });
  }

  if (mode === "schedule" && at) {
    const r = await checkPostSchedule(userId, postId, at);
    for (const i of r.issues) {
      if (i.code === "already_sent" || i.code === "no_targets" || i.code === "not_connected") continue; // listed above, per account
      const area: ReadinessArea = i.code === "platform_limit" ? (isMediaMessage(i.message) ? "media" : "copy") : "schedule";
      block({ code: i.code, area, platform: i.platform, message: i.message });
    }
    for (const w of r.warnings) warnings.push({ code: w.code, area: "schedule", platform: w.platform, message: w.message, severity: "warning" });
  }
  return { ok: issues.length === 0, issues: dedupe(issues), warnings, revision: post.updatedAt.toISOString() };
}

/** A booking's platform_limit is about the words or the file; the file ones name it. */
const isMediaMessage = (m: string) => /video|photo|file|image|slide|second|resolution|MB|GB|format/i.test(m) && !/caption|title|hashtag|character|words|comment/i.test(m);

function dedupe(xs: ReadinessIssue[]) {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = `${x.code}|${x.platform ?? ""}|${x.accountId ?? ""}|${x.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * A launch that names the revision it was checked at goes ahead only on that same version: an edit made since (in
 * another tab, by a teammate, by the agent) means the checks ran on words that are no longer there.
 */
export async function assertRevision(userId: string, postId: string, revision: string) {
  const post = await ownedPost(userId, postId);
  if (post.updatedAt.getTime() !== new Date(revision).getTime()) throw new HttpError(409, "This post changed since it was checked. Check it again, then send it.", "STALE_REVISION");
}

/** A launch from the fix flow is refused with every blocking issue, so the popup can open on all of them at once. */
export async function assertReady(userId: string, postId: string, mode: "now" | "schedule", at: Date | null) {
  const r = await launchReadiness(userId, postId, mode, at);
  if (!r.ok) throw new HttpError(422, r.issues[0]!.message, "NOT_READY", { issues: r.issues, revision: r.revision });
  return r;
}
