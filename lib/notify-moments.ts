import "server-only";
import { db } from "./db";
import { notify, type NoticeInput } from "./retention/notices";

/*
 * R1623: notices raised where a thing happens and nowhere else: the clipper, a creator's own store, their account's
 * security. Every one is keyed by the thing itself, so a retry says nothing twice, and none of them can throw: a clip,
 * a sale or a sign-in never fails because telling somebody about it did.
 */
const tell = (userId: string, n: NoticeInput, opts: Parameters<typeof notify>[2] = {}) =>
  notify(userId, n, opts).catch((e) => (console.error(JSON.stringify({ evt: "notify.moment_failed", kind: n.kind, error: (e as Error)?.message?.slice(0, 160) ?? "error" })), null));

/** A server render finished or failed. Speaks once the job has nothing left in line, with how many are ready. */
export async function clipSettled(jobId: string, ownerId: string) {
  try {
    const live = { jobId, ownerId, deletedAt: null, status: { not: "discarded" } };
    // A pending clip with no phase was never sent to render: only the ones in line hold the note back.
    const waiting = await db.generatedClip.count({ where: { ...live, OR: [{ renderStatus: "rendering" }, { renderStatus: "pending", renderPhase: { not: null } }] } });
    if (waiting) return null;
    const rows = await db.generatedClip.findMany({ where: { ...live, renderStatus: { in: ["rendered", "failed"] } }, select: { id: true, title: true, renderStatus: true, renderedAt: true, renderError: true, updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 200 });
    // The last hour is this run; clips made on another day are not news again.
    const ready = rows.filter((r) => r.renderStatus === "rendered" && r.renderedAt && Date.now() - r.renderedAt.getTime() < 60 * 60_000);
    const failed = rows.filter((r) => r.renderStatus === "failed" && Date.now() - r.updatedAt.getTime() < 60 * 60_000);
    const href = `/clipper?job=${encodeURIComponent(jobId)}`;
    if (ready.length) {
      const one = ready.length === 1;
      return await tell(ownerId, {
        kind: "clips_ready",
        tone: "info",
        title: one ? "Your clip is ready" : `${ready.length} clips are ready`,
        body: `${one ? `"${ready[0].title.slice(0, 60)}" is rendered.` : "They are rendered and waiting for you."}${failed.length ? ` ${failed.length} could not be made.` : ""} Watch and post ${one ? "it" : "them"} from the Clipper.`,
        href,
        action: one ? "Open the clip" : "Open the clips",
        key: `clips:${jobId}:${ready[0].id}`,
      });
    }
    if (!failed.length) return null;
    return await tell(ownerId, { kind: "clip_failed", tone: "warn", title: failed.length === 1 ? "A clip could not be made" : `${failed.length} clips could not be made`, body: failed[0].renderError?.slice(0, 160) || "Open the Clipper to see why and try again.", href, action: "See what happened", key: `clipfail:${jobId}:${failed[0].id}` });
  } catch (e) {
    console.error("[notify] clip", (e as Error).message);
    return null;
  }
}

/** The video behind a YouTube link could not be fetched, for good. */
export const clipFetchFailed = (jobId: string, ownerId: string, why: string) =>
  tell(ownerId, { kind: "clip_failed", tone: "warn", title: "Your video could not be fetched", body: why.slice(0, 160), href: `/clipper?job=${encodeURIComponent(jobId)}`, action: "See what happened", key: `clipfetch:${jobId}` });

/** A sale in the creator's own store, after the payment was confirmed with the provider. Test orders say so. */
export const saleMade = (userId: string, o: { id: string; title: string; amount: string; test: boolean }) =>
  tell(userId, { kind: "sale", tone: "info", title: `You sold ${o.title.slice(0, 50)}`, body: `${o.amount} paid and confirmed.${o.test ? " This was a test order." : ""}`, href: "/sell/orders", action: "View order", key: `sale:${o.id}` });

/** Razorpay's word on whether the creator can be paid. Only the three answers that change something for them. */
export function payoutMoved(userId: string, sellerId: string, status: string) {
  const say: Record<string, Pick<NoticeInput, "tone" | "title" | "body" | "action">> = {
    activated: { tone: "info", title: "Your payouts are approved", body: "Your store can take orders and your share is paid out after the hold.", action: "Open your store" },
    needs_clarification: { tone: "warn", title: "Payouts need a detail from you", body: "Razorpay could not confirm something you sent. Fix it to start getting paid.", action: "Fix it" },
    suspended: { tone: "danger", title: "Your payouts are stopped", body: "Razorpay suspended your seller account, so new sales are refused. Open your store to see what to do.", action: "Open your store" },
  };
  const s = say[status];
  // Once a day per answer: a flapping status is one conversation.
  return s ? tell(userId, { kind: "payout_update", href: "/sell", key: `payout:${sellerId}:${status}:${new Date().toISOString().slice(0, 10)}`, ...s }, { email: status !== "activated" }) : Promise.resolve(null);
}

const SECURITY = {
  password: { title: "Your password was changed", body: "Every other device was signed out. If this was not you, reset it now." },
  on: { title: "Two-step sign-in is on", body: "Signing in now also needs a code. If this was not you, change your password." },
  off: { title: "Two-step sign-in was turned off", body: "Your password alone signs you in now. If this was not you, change it." },
  codes: { title: "New recovery codes were made", body: "The old codes stopped working. If this was not you, change your password." },
} as const;
export const securityChanged = (userId: string, what: keyof typeof SECURITY, now = new Date()) =>
  tell(userId, { kind: "security_alert", tone: "warn", ...SECURITY[what], href: "/settings?tab=security", action: "Review security", key: `sec:${userId}:${what}:${Math.floor(now.getTime() / 60_000)}` }, { now });

const OS: Record<string, string> = { "iPhone or iPad": "iOS", Mac: "macOS" };
/** A sign-in on a kind of device this person has not used in the last 90 days (the activity log). A new account says nothing. */
export async function newDevice(userId: string, sessionId: string) {
  try {
    const now = await db.userSession.findUnique({ where: { id: sessionId }, select: { label: true, place: true } });
    if (!now) return null;
    const { label, place } = now;
    const [browser, os] = label.split(" on ");
    // A label too vague to compare ("A browser") would cry wolf on every sign-in.
    if (!os) return null;
    const before = { userId, at: { lt: new Date(Date.now() - 2 * 60_000) } };
    const [open, used, any] = await Promise.all([
      db.userSession.findFirst({ where: { userId, id: { not: sessionId }, label }, select: { id: true } }),
      db.activityEvent.findFirst({ where: { ...before, os: OS[os] ?? os, browser }, select: { id: true } }),
      db.activityEvent.findFirst({ where: before, select: { id: true } }),
    ]);
    if (open || used || !any) return null;
    return await tell(userId, { kind: "security_alert", tone: "warn", title: "New sign-in to your account", body: `${label}${place ? `, near ${place}` : ""}. If this was not you, sign it out and change your password.`, href: "/settings?tab=security", action: "Review sign-ins", key: `signin:${sessionId}` });
  } catch (e) {
    console.error("[notify] sign-in", (e as Error).message);
    return null;
  }
}
