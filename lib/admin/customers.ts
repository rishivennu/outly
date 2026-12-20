import "server-only";
import { db } from "../db";
import { HttpError } from "../http";
import { isPracticeAccount } from "../social/registry";
import { isProfileImg } from "../profile-card-core";
import { mergeOnboarding, parseOnboarding, type OnboardingView } from "../onboarding-core";
import { accessFor, audit } from "../billing/access";
import { adminEvent } from "./route";
import type { AdminSession } from "./auth";
import { PLATFORMS, PLATFORM_META } from "../domain";
import { SAMPLE_DOMAIN } from "./sample";
import { NOTE_MAX, buildWhere, proven, signInWays, totals, type Option, type UserFilters } from "./customers-core";

/**
 * R1539: Admin, Users, the server half. Batched reads for a page of the list (guided setup, lifetime paid, failed
 * payments still open), everything the customer page shows, staff notes, and the support actions. Every action
 * goes through the same code the customer's own buttons use, and each one writes the audit log with who and why.
 */

type Who = Pick<AdminSession, "id" | "name" | "login" | "role">;
const actorOf = (a: Who) => ({ login: a.login, role: a.role });

/** The Plan and Connected filter options: every plan in the database and every platform. */
export async function listOptions(): Promise<{ plans: Option[]; platforms: Option[] }> {
  const rows = await db.plan.findMany({ orderBy: { sortOrder: "asc" }, select: { slug: true, name: true } });
  return {
    plans: [{ value: "", label: "Any plan" }, { value: "free", label: "Free" }, ...rows.filter((p) => p.slug !== "free" && p.name.toLowerCase() !== "free").map((p) => ({ value: p.slug, label: p.name }))],
    platforms: [{ value: "", label: "Any platform" }, ...PLATFORMS.map((p) => ({ value: p, label: PLATFORM_META[p].name }))],
  };
}

// Postgres matches text case-sensitively unless asked; SQLite (dev) already ignores case and has no `mode`.
const ci = () => ((process.env.DATABASE_URL ?? "").startsWith("postgres") ? { mode: "insensitive" as const } : {});

/** The list's `where`, shared by the page and the CSV export. */
export async function listWhere(x: UserFilters, now = Date.now()) {
  const payFailedIds = x.tag === "payfailed" ? [...(await openPaymentFailures(new Date(now))).keys()] : undefined;
  return buildWhere(x, { ci: ci(), now, sampleDomain: SAMPLE_DOMAIN, payFailedIds });
}

export type SetupInfo = { view: OnboardingView; started: boolean };

/** The guided setup for a page of people, in five reads however many there are. The same facts as lib/onboarding.ts. */
export async function setupFor(ids: string[]): Promise<Map<string, SetupInfo>> {
  const out = new Map<string, SetupInfo>();
  if (!ids.length) return out;
  const where = { userId: { in: ids } };
  const [users, accounts, media, texts, launched] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } }, select: { id: true, onboarding: true, niche: true, bio: true, handle: true, avatar: true } }),
    db.socialAccount.findMany({ where: { ...where, status: "connected" }, select: { userId: true, platformUserId: true } }),
    db.media.groupBy({ by: ["userId"], where, _count: { _all: true } }),
    db.post.groupBy({ by: ["userId"], where: { ...where, format: "text" }, _count: { _all: true } }),
    db.post.groupBy({ by: ["userId"], where: { ...where, OR: [{ launchedAt: { not: null } }, { status: { in: ["scheduled", "published", "partial"] } }] }, _count: { _all: true } }),
  ]);
  const conn = new Set(accounts.filter((a) => !isPracticeAccount(a)).map((a) => a.userId));
  const has = (rows: { userId: string }[]) => new Set(rows.map((r) => r.userId));
  const [m, t, l] = [has(media), has(texts), has(launched)];
  for (const u of users) {
    const saved = parseOnboarding(u.onboarding);
    const facts = {
      owner: true,
      connected: conn.has(u.id),
      profile: !!(u.niche?.trim() || u.bio?.trim() || u.handle?.trim() || isProfileImg(u.avatar, "avatar")),
      uploaded: m.has(u.id) || t.has(u.id),
      scheduled: l.has(u.id),
    };
    out.set(u.id, { view: mergeOnboarding(saved, facts), started: !!saved });
  }
  return out;
}

/** Lifetime paid per person, per currency (succeeded payments only; a refunded payment has its own status). */
export async function paidFor(ids: string[]): Promise<Map<string, { currency: string; minor: number }[]>> {
  const out = new Map<string, { currency: string; minor: number }[]>();
  if (!ids.length) return out;
  const rows = await db.payment.groupBy({ by: ["userId", "currency"], where: { userId: { in: ids }, status: "succeeded" }, _sum: { amountMinor: true } });
  for (const r of rows) out.set(r.userId, [...(out.get(r.userId) ?? []), { currency: r.currency, minor: r._sum.amountMinor ?? 0 }]);
  for (const [k, v] of out) out.set(k, totals(v));
  return out;
}

/**
 * Failed payments that are still open: a failure in the last 30 days with no successful payment after it.
 * A retry that went through clears it. `ids` limits it to a page of people; leave it out for the whole list filter.
 */
export async function openPaymentFailures(now = new Date(), ids?: string[]): Promise<Map<string, Date>> {
  const since = new Date(now.getTime() - 30 * 864e5);
  const failed = await db.payment.findMany({ where: { status: "failed", createdAt: { gte: since }, ...(ids ? { userId: { in: ids } } : {}) }, select: { userId: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 2000 });
  const last = new Map<string, Date>();
  for (const f of failed) last.set(f.userId, f.createdAt);
  if (!last.size) return last;
  const ok = await db.payment.findMany({ where: { status: "succeeded", userId: { in: [...last.keys()] }, createdAt: { gte: since } }, select: { userId: true, createdAt: true } });
  for (const p of ok) if (p.createdAt > last.get(p.userId)!) last.delete(p.userId);
  return last;
}

/** Everything the customer page shows, in one parallel read. Null when there is no such account. */
export async function customerDetail(id: string, now = new Date()) {
  const u = await db.user.findUnique({
    where: { id },
    select: {
      id: true, name: true, email: true, avatar: true, timezone: true, createdAt: true, lastActiveAt: true, lastSeenAt: true, suspendedAt: true,
      emailVerifiedAt: true, emailVerifiedFor: true, phone: true, phoneVerifiedAt: true, passwordHash: true, authId: true, appleSub: true, totpEnabledAt: true,
      foundingNo: true, foundingAt: true, foundingPct: true, handle: true, niche: true, signupSource: true, referralCode: true, referredById: true,
      locCountry: true, locRegion: true, locCity: true, locVia: true, locAt: true, weeklyReport: true, keepOriginals: true,
    },
  });
  if (!u) return null;
  const mine = { userId: id };
  const since30 = new Date(now.getTime() - 30 * 864e5);
  const [subs, payments, paid, refunds, grants, accounts, postCounts, nextPost, lastPost, failedTargets, tickets, sessions, devices, trusted, referrer, referrals, notes, history, setup, access, team, seats, mediaCount, openFail] = await Promise.all([
    db.subscription.findMany({ where: mine, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, status: true, endReason: true, priceMinor: true, currency: true, interval: true, provider: true, currentPeriodEnd: true, cancelAtPeriodEnd: true, canceledAt: true, pausedUntil: true, autoRenew: true, priceTier: true, sample: true, createdAt: true, plan: { select: { name: true, slug: true } } } }),
    db.payment.findMany({ where: mine, orderBy: { createdAt: "desc" }, take: 25, select: { id: true, amountMinor: true, currency: true, status: true, provider: true, purpose: true, interval: true, failureReason: true, createdAt: true } }),
    db.payment.groupBy({ by: ["currency"], where: { ...mine, status: "succeeded" }, _sum: { amountMinor: true }, _count: { _all: true } }),
    db.payment.count({ where: { ...mine, status: "refunded" } }),
    db.planGrant.findMany({ where: { OR: [mine, { email: u.email.toLowerCase() }] }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, status: true, source: true, startsAt: true, endsAt: true, note: true, grantedBy: true, revokedAt: true, plan: { select: { name: true } } } }),
    db.socialAccount.findMany({ where: mine, orderBy: { createdAt: "asc" }, select: { id: true, platform: true, platformUserId: true, username: true, displayName: true, status: true, createdAt: true, updatedAt: true, tokenExpiresAt: true } }),
    db.post.groupBy({ by: ["status"], where: { ...mine, archivedAt: null }, _count: { _all: true } }),
    db.post.findFirst({ where: { ...mine, status: "scheduled", scheduledAt: { gte: now } }, orderBy: { scheduledAt: "asc" }, select: { scheduledAt: true } }),
    db.post.findFirst({ where: { ...mine, publishedAt: { not: null } }, orderBy: { publishedAt: "desc" }, select: { publishedAt: true } }),
    db.postTarget.findMany({ where: { post: mine, platformStatus: "failed", practice: false, updatedAt: { gte: since30 } }, orderBy: { updatedAt: "desc" }, take: 5, select: { id: true, platform: true, errorMessage: true, errorCode: true, updatedAt: true } }),
    db.ticket.findMany({ where: { OR: [mine, { email: u.email }] }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, ref: true, subject: true, status: true, priority: true, createdAt: true, updatedAt: true } }),
    db.userSession.findMany({ where: { ...mine, expiresAt: { gt: now } }, orderBy: { lastSeenAt: "desc" }, take: 10, select: { id: true, label: true, place: true, app: true, createdAt: true, lastSeenAt: true } }),
    db.pushDevice.findMany({ where: mine, orderBy: { lastSeenAt: "desc" }, take: 5, select: { id: true, platform: true, createdAt: true, lastSeenAt: true } }),
    db.trustedDevice.count({ where: { ...mine, expiresAt: { gt: now } } }),
    u.referredById ? db.user.findUnique({ where: { id: u.referredById }, select: { id: true, name: true, email: true } }) : null,
    db.referral.groupBy({ by: ["status"], where: { referrerId: id }, _count: { _all: true } }),
    db.customerNote.findMany({ where: mine, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, authorId: true, authorName: true, body: true, createdAt: true } }),
    db.auditLog.findMany({ where: { OR: [{ targetType: "user", targetId: id }, { email: u.email.toLowerCase() }] }, orderBy: { createdAt: "desc" }, take: 50, select: { id: true, actor: true, actorRole: true, action: true, note: true, createdAt: true } }),
    setupFor([id]).then((m) => m.get(id) ?? null),
    accessFor(id, now).catch(() => null),
    db.teamMember.findMany({ where: { userId: id, status: "active" }, select: { role: true, owner: { select: { id: true, name: true } } } }),
    db.teamMember.count({ where: { ownerId: id, status: "active" } }),
    db.media.count({ where: { ...mine, deletedAt: null } }),
    openPaymentFailures(now, [id]).then((m) => m.get(id) ?? null),
  ]);
  const counts = Object.fromEntries(postCounts.map((p) => [p.status, p._count._all])) as Record<string, number>;
  const best = access?.best ?? null;
  // The sign-in secrets only feed signInWays: they leave the object here, so no later spread can carry them on.
  const { passwordHash, authId, appleSub, ...safe } = u;
  return {
    user: {
      ...safe,
      proven: proven(u),
      signIn: signInWays({ passwordHash, authId, appleSub, phoneVerifiedAt: u.phoneVerifiedAt }),
    },
    access: best ? { plan: best.plan.name, source: best.source, endsAt: best.endsAt } : null,
    subs,
    active: subs.find((s) => s.status === "active") ?? null,
    payments,
    paid: totals(paid.map((p) => ({ currency: p.currency, minor: p._sum.amountMinor ?? 0 }))),
    paidCount: paid.reduce((a, p) => a + p._count._all, 0),
    refunds,
    openFail,
    grants,
    accounts: accounts.map((a) => ({ ...a, practice: isPracticeAccount(a), platformUserId: undefined })),
    posts: { counts, total: Object.values(counts).reduce((a, b) => a + b, 0), next: nextPost?.scheduledAt ?? null, last: lastPost?.publishedAt ?? null, failed: failedTargets },
    tickets,
    sessions,
    devices,
    trusted,
    referrer,
    referrals: Object.fromEntries(referrals.map((r) => [r.status, r._count._all])) as Record<string, number>,
    notes,
    history,
    setup,
    seats,
    team,
    mediaCount,
  };
}

export type CustomerDetail = NonNullable<Awaited<ReturnType<typeof customerDetail>>>;

async function emailOf(userId: string) {
  const u = await db.user.findUnique({ where: { id: userId }, select: { email: true } });
  if (!u) throw new HttpError(404, "We couldn't find that account.", "NOT_FOUND");
  return u.email;
}

// ------------------------------------------------------------------ notes

export async function addNote(userId: string, admin: Who, raw: string) {
  const body = raw.trim().slice(0, NOTE_MAX);
  if (!body) throw new HttpError(400, "Write the note first.", "VALIDATION");
  await emailOf(userId);
  return db.customerNote.create({ data: { userId, authorId: admin.id, authorName: admin.name.slice(0, 120), body }, select: { id: true, authorId: true, authorName: true, body: true, createdAt: true } });
}

/** Whoever wrote a note can delete it; a super admin can delete any. The trail keeps that it happened, not the words. */
export async function deleteNote(userId: string, noteId: string, admin: Who) {
  const n = await db.customerNote.findFirst({ where: { id: noteId, userId }, select: { id: true, authorId: true, authorName: true, createdAt: true } });
  if (!n) throw new HttpError(404, "That note is already gone.", "NOT_FOUND");
  if (n.authorId !== admin.id && admin.role !== "super") throw new HttpError(403, "Only the person who wrote a note, or a super admin, can delete it.", "FORBIDDEN");
  await db.customerNote.delete({ where: { id: n.id } });
  await audit({ actor: actorOf(admin), action: "account.note_delete", targetType: "user", targetId: userId, email: await emailOf(userId).catch(() => null), note: `A note by ${n.authorName} from ${n.createdAt.toISOString().slice(0, 10)}` });
}

// ------------------------------------------------------------------ support actions

export const SUPPORT_ACTIONS = ["reset_2fa", "sign_out", "send_confirm", "delete"] as const;
export type SupportAction = (typeof SUPPORT_ACTIONS)[number];

/**
 * Delete is for super admins only: it can't be undone. Resetting two-step sign-in and signing someone out touch
 * account security, so they stay with support and super admins; finance sees the page but not those two.
 * Sending the confirm link is open to everyone in the users area.
 */
export const mayRun = (role: string, action: SupportAction) =>
  action === "delete" ? role === "super" : action === "send_confirm" ? true : role === "super" || role === "support";

export async function runSupport(userId: string, action: SupportAction, admin: Who, o: { reason: string; confirm?: string }) {
  if (!mayRun(admin.role, action))
    throw new HttpError(403, action === "delete" ? "Only a super admin can delete an account." : "Only support or a super admin can do this.", "FORBIDDEN");
  const email = await emailOf(userId);
  const reason = o.reason.trim().slice(0, 300);
  if ((action === "reset_2fa" || action === "delete") && reason.length < 4) throw new HttpError(400, "Add a short reason for the audit trail.", "VALIDATION");
  const trail = (a: string, after?: unknown) => audit({ actor: actorOf(admin), action: a, targetType: "user", targetId: userId, email, after, note: reason });

  if (action === "reset_2fa") {
    const { adminReset } = await import("../otp/two-factor");
    const r = await adminReset(userId);
    if (!r.changed) throw new HttpError(409, "Two-step sign-in is already off for them.", "NOOP");
    await trail("account.2fa_reset");
    return { message: "Two-step sign-in is off. They got an email saying so." };
  }
  if (action === "sign_out") {
    const [{ revokeAllSessions }, { forgetAllTrusted }] = await Promise.all([import("../auth"), import("../trusted-device")]);
    const n = await db.userSession.count({ where: { userId } });
    await revokeAllSessions(userId);
    await forgetAllTrusted(userId);
    await trail("account.sign_out_all", { sessions: n });
    return { message: n ? `Signed out of ${n} ${n === 1 ? "device" : "devices"}.` : "Signed out everywhere." };
  }
  if (action === "send_confirm") {
    const { sendConfirmLink } = await import("../founding");
    await sendConfirmLink(userId);
    await trail("account.confirm_link");
    return { message: `Confirm link sent to ${email}.` };
  }
  // delete
  if ((o.confirm ?? "").trim().toLowerCase() !== email.toLowerCase()) throw new HttpError(400, "Type their email exactly to confirm.", "CONFIRM");
  const mandate = await db.subscription.findFirst({ where: { userId, status: "active", autoRenew: true, providerSubId: { not: null }, cancelAtPeriodEnd: false }, select: { id: true } });
  if (mandate) throw new HttpError(409, "They have a plan that renews by itself at the payment gateway. Cancel it in Subscriptions first, so they aren't charged again.", "LIVE_MANDATE");
  const { deleteAccount } = await import("../account");
  await deleteAccount({ id: userId, actor: null }, email);
  // The person is gone: the trail keeps the account id and the reason, not the address. A failing trail write
  // must not report an error for an account that is already deleted.
  try {
    await audit({ actor: actorOf(admin), action: "account.delete", targetType: "user", targetId: userId, email: null, note: reason });
    await adminEvent("account", `${admin.name} deleted an account`, reason || undefined, "/admin/users");
  } catch (e) {
    console.error("[admin] account deleted, trail write failed", userId, e);
  }
  return { message: "Account deleted." };
}
