import "server-only";
import { db } from "../db";
import { PLATFORM_META, PLATFORMS, type Platform } from "../domain";
import type { Scope } from "../profiles-core";
import { targetErrorCopy } from "../../components/shared/errorCopy";

/** What Pip can act on for a signed-in creator: failed posts, broken connections, tokens about to lapse. */
export type ChatContextItem =
  | { kind: "failed"; id: string; platform: Platform; title: string; targetId: string; reconnect: boolean }
  | { kind: "reconnect"; id: string; platform: Platform }
  | { kind: "expiring"; id: string; platform: Platform; days: number };

const isPlatform = (p: string): p is Platform => (PLATFORMS as readonly string[]).includes(p);
const DAY = 864e5;

export async function chatContext(userId: string, now = new Date()): Promise<ChatContextItem[]> {
  const [failed, accounts] = await Promise.all([
    db.postTarget.findMany({
      where: { platformStatus: "failed", practice: false, post: { userId }, updatedAt: { gte: new Date(now.getTime() - 14 * DAY) } },
      select: { id: true, platform: true, errorCode: true, post: { select: { title: true, hook: true } } },
      orderBy: { updatedAt: "desc" },
      take: 3,
    }),
    db.socialAccount.findMany({ where: { userId, status: { in: ["connected", "needs_reconnect"] } }, select: { id: true, platform: true, status: true, tokenExpiresAt: true, refreshToken: true } }),
  ]);
  const out: ChatContextItem[] = [];
  const broken = new Set<string>();
  for (const a of accounts) {
    if (!isPlatform(a.platform)) continue;
    if (a.status === "needs_reconnect") {
      broken.add(a.platform);
      out.push({ kind: "reconnect", id: `r-${a.id}`, platform: a.platform });
    } else if (a.tokenExpiresAt && !a.refreshToken) {
      // Tokens with a refresh token renew themselves; only the ones that can't are worth a warning.
      const days = Math.ceil((a.tokenExpiresAt.getTime() - now.getTime()) / DAY);
      if (days >= 0 && days <= 7) out.push({ kind: "expiring", id: `e-${a.id}`, platform: a.platform, days: Math.max(1, days) });
    }
  }
  for (const t of failed) {
    if (!isPlatform(t.platform)) continue;
    const title = (t.post.title || t.post.hook || "Your post").split("\n")[0].slice(0, 60);
    out.unshift({ kind: "failed", id: `f-${t.id}`, platform: t.platform, title, targetId: t.id, reconnect: broken.has(t.platform) || t.errorCode === "AUTH_EXPIRED" || t.errorCode === "NOT_CONNECTED" });
  }
  return out.slice(0, 4);
}

/** R1480: one failed place, as the chat model may see it. Only the friendly words the post card shows: no raw error, no ids. */
export interface FailedFact {
  platform: Platform;
  title: string;
  at: Date;
  reason: string;
  button: string;
}

/** Most failed places the chat model is told about. */
export const FAILED_FACTS_MAX = 5;

/**
 * R1480: the signed-in creator's recent failed places (last 14 days, newest first), for "why didn't my post go out?".
 * Same owner as the cards above; a limited teammate (`scope`) sees only their accounts' places.
 */
export async function failedFacts(userId: string, scope: Scope = null, now = new Date()): Promise<FailedFact[]> {
  const rows = await db.postTarget.findMany({
    where: { platformStatus: "failed", practice: false, post: { userId }, updatedAt: { gte: new Date(now.getTime() - 14 * DAY) }, ...(scope ? { socialAccountId: { in: scope } } : {}) },
    select: { platform: true, errorCode: true, options: true, updatedAt: true, post: { select: { title: true, hook: true } } },
    orderBy: { updatedAt: "desc" },
    take: FAILED_FACTS_MAX,
  });
  return rows.flatMap((t) => {
    if (!isPlatform(t.platform)) return [];
    const copy = targetErrorCopy(t.platform, t.errorCode, t.options);
    const title = (t.post.title || t.post.hook || "Your post").split("\n")[0].replace(/["\r]/g, "").trim().slice(0, 60) || "Your post";
    return [{ platform: t.platform, title, at: t.updatedAt, reason: copy.title, button: copy.action }];
  });
}

const ago = (at: Date, now: Date) => {
  const h = Math.max(0, Math.floor((now.getTime() - at.getTime()) / 36e5));
  if (h < 1) return "under an hour ago";
  if (h < 24) return `${h} ${h === 1 ? "hour" : "hours"} ago`;
  const d = Math.floor(h / 24);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
};

/** R1480: the prompt block for the chat model. Times are relative, so no time zone is involved. */
export function failedFactsBlock(facts: readonly FailedFact[], now = new Date()) {
  const lines = facts.slice(0, FAILED_FACTS_MAX).map((f) => `- ${PLATFORM_META[f.platform].name}: "${f.title}", failed ${ago(f.at, now)}. Reason: ${f.reason} Button: ${f.button}.`);
  return [
    "THIS PERSON'S FAILED POSTS (last 14 days, newest first):",
    lines.length ? lines.join("\n") : "(none)",
    "When they ask why a post didn't go out or failed, answer from this list only: name the platform and its reason, then tell them to open **Content**, press the post, and use **Fix it** or the button named for that platform. If the list is empty, say you see no failed posts in the last 14 days and ask which post they mean. Never guess another reason.",
  ].join("\n");
}
